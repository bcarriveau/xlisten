#include "MiniServer.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstring>

namespace phonesync {

// ---------------------------------------------------------------- helpers
namespace {

double nowMs() {
    using namespace std::chrono;
    return duration_cast<duration<double, std::milli>>(steady_clock::now().time_since_epoch()).count();
}

// Compact SHA-1 (only used for the WebSocket handshake).
struct Sha1 {
    uint32_t h[5] = { 0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0 };
    static uint32_t rol(uint32_t v, int b) { return (v << b) | (v >> (32 - b)); }
    void block(const uint8_t* p) {
        uint32_t w[80];
        for (int i = 0; i < 16; i++)
            w[i] = (uint32_t)p[i * 4] << 24 | (uint32_t)p[i * 4 + 1] << 16 | (uint32_t)p[i * 4 + 2] << 8 | p[i * 4 + 3];
        for (int i = 16; i < 80; i++)
            w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
        for (int i = 0; i < 80; i++) {
            uint32_t f, k;
            if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
            else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6; }
            uint32_t t = rol(a, 5) + f + e + k + w[i];
            e = d; d = c; c = rol(b, 30); b = a; a = t;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    std::string digest(const std::string& msg) {
        std::string m = msg;
        uint64_t bits = (uint64_t)msg.size() * 8;
        m += (char)0x80;
        while (m.size() % 64 != 56) m += (char)0;
        for (int i = 7; i >= 0; i--) m += (char)((bits >> (i * 8)) & 0xff);
        for (size_t i = 0; i < m.size(); i += 64) block((const uint8_t*)m.data() + i);
        std::string out;
        for (int i = 0; i < 5; i++)
            for (int j = 3; j >= 0; j--) out += (char)((h[i] >> (j * 8)) & 0xff);
        return out;
    }
};

std::string base64(const std::string& in) {
    static const char* t = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string o;
    size_t i = 0;
    for (; i + 2 < in.size(); i += 3) {
        uint32_t v = (uint8_t)in[i] << 16 | (uint8_t)in[i + 1] << 8 | (uint8_t)in[i + 2];
        o += t[v >> 18]; o += t[(v >> 12) & 63]; o += t[(v >> 6) & 63]; o += t[v & 63];
    }
    if (i + 1 == in.size()) {
        uint32_t v = (uint8_t)in[i] << 16;
        o += t[v >> 18]; o += t[(v >> 12) & 63]; o += "==";
    } else if (i + 2 == in.size()) {
        uint32_t v = (uint8_t)in[i] << 16 | (uint8_t)in[i + 1] << 8;
        o += t[v >> 18]; o += t[(v >> 12) & 63]; o += t[(v >> 6) & 63]; o += '=';
    }
    return o;
}

std::string lower(std::string s) {
    for (auto& c : s) c = (char)tolower((unsigned char)c);
    return s;
}
std::string trim(const std::string& s) {
    size_t a = s.find_first_not_of(" \t"), b = s.find_last_not_of(" \t\r");
    return a == std::string::npos ? "" : s.substr(a, b - a + 1);
}
std::string ext(const std::string& f) {
    size_t d = f.rfind('.'), sl = f.rfind('/');
    if (d == std::string::npos || (sl != std::string::npos && d < sl)) return "";
    return lower(f.substr(d + 1));
}
const char* mimeFor(const std::string& e, bool audio) {
    if (audio) {
        if (e == "mp3") return "audio/mpeg";
        if (e == "m4a" || e == "mp4" || e == "aac") return "audio/mp4";
        if (e == "ogg" || e == "oga" || e == "opus") return "audio/ogg";
        if (e == "wav") return "audio/wav";
        if (e == "flac") return "audio/flac";
        return nullptr;
    }
    if (e == "html") return "text/html; charset=utf-8";
    if (e == "js") return "text/javascript; charset=utf-8";
    if (e == "css") return "text/css; charset=utf-8";
    if (e == "json") return "application/json";
    if (e == "webmanifest") return "application/manifest+json";
    if (e == "png") return "image/png";
    if (e == "svg") return "image/svg+xml";
    if (e == "ico") return "image/x-icon";
    if (e == "txt") return "text/plain; charset=utf-8";
    return nullptr;
}
const char* reason(int s) {
    switch (s) {
    case 101: return "Switching Protocols";
    case 200: return "OK";
    case 204: return "No Content";
    case 302: return "Found";
    case 206: return "Partial Content";
    case 301: return "Moved Permanently";
    case 400: return "Bad Request";
    case 403: return "Forbidden";
    case 404: return "Not Found";
    case 405: return "Method Not Allowed";
    case 416: return "Range Not Satisfiable";
    case 431: return "Request Header Fields Too Large";
    case 503: return "Service Unavailable";
    default: return "Error";
    }
}

} // namespace

std::string wsAcceptKey(const std::string& key) {
    Sha1 s;
    return base64(s.digest(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"));
}

bool safeRelativePath(const std::string& rel) {
    if (rel.empty() || rel[0] == '/' || rel.find('\\') != std::string::npos || rel.find('\0') != std::string::npos)
        return false;
    size_t start = 0;
    while (true) {
        size_t end = rel.find('/', start);
        std::string seg = rel.substr(start, end == std::string::npos ? std::string::npos : end - start);
        if (seg.empty() || seg == "." || seg == ".." || seg[0] == '.')
            return false; // also hides dotfiles
        if (end == std::string::npos) return true;
        start = end + 1;
    }
}

bool audioFileAvailable(const std::string& musicDir, const std::string& rel) {
    if (!safeRelativePath(rel) || !mimeFor(ext(rel), true)) return false;
    const std::string path = musicDir + "/" + rel;
    struct stat st;
    return stat(path.c_str(), &st) == 0 && S_ISREG(st.st_mode) && st.st_size > 0 && access(path.c_str(), R_OK) == 0;
}

std::string urlDecode(const std::string& s) {
    std::string o;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '%' && i + 2 < s.size() && isxdigit((unsigned char)s[i + 1]) && isxdigit((unsigned char)s[i + 2])) {
            o += (char)strtol(s.substr(i + 1, 2).c_str(), nullptr, 16);
            i += 2;
        } else {
            o += s[i];
        }
    }
    return o;
}

// ---------------------------------------------------------------- connection
struct MiniServer::Conn {
    int fd = -1;
    int id = 0;
    bool ws = false;
    bool closeAfterWrite = false;
    bool dead = false;
    std::string in;
    std::string out;
    size_t outOff = 0;
    // file streaming
    int fileFd = -1;
    uint64_t fileOff = 0, fileRemain = 0;
    // websocket fragment assembly
    std::string frag;
    double lastRx = 0;
    double lastPing = 0;
    size_t pending() const { return out.size() - outOff; }
};

MiniServer::MiniServer(Config c) : m_cfg(std::move(c)) {}
MiniServer::~MiniServer() { stop(); }

bool MiniServer::start(std::string* err) {
    if (m_run) return true;
    m_listen = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (m_listen < 0) { if (err) *err = strerror(errno); return false; }
    int one = 1;
    setsockopt(m_listen, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)m_cfg.port);
    a.sin_addr.s_addr = inet_addr(m_cfg.bindAddr.c_str());
    if (bind(m_listen, (sockaddr*)&a, sizeof(a)) < 0 || listen(m_listen, 128) < 0) {
        if (err) *err = std::string("port ") + std::to_string(m_cfg.port) + ": " + strerror(errno);
        close(m_listen);
        m_listen = -1;
        return false;
    }
    fcntl(m_listen, F_SETFL, fcntl(m_listen, F_GETFL) | O_NONBLOCK);
    if (pipe(m_wake) < 0) { close(m_listen); m_listen = -1; return false; }
    for (int i = 0; i < 2; i++) {
        fcntl(m_wake[i], F_SETFL, fcntl(m_wake[i], F_GETFL) | O_NONBLOCK);
        fcntl(m_wake[i], F_SETFD, FD_CLOEXEC);
    }
    m_run = true;
    m_thread = std::thread([this]() { loop(); });
    return true;
}

void MiniServer::stop() {
    if (!m_run.exchange(false)) return;
    if (m_wake[1] >= 0) { char b = 1; (void)!write(m_wake[1], &b, 1); }
    if (m_thread.joinable()) m_thread.join();
    for (auto& kv : m_conns) {
        if (kv.second->fileFd >= 0) close(kv.second->fileFd);
        close(kv.second->fd);
    }
    m_conns.clear();
    m_wsCount = 0;
    if (m_listen >= 0) close(m_listen);
    for (int i = 0; i < 2; i++) if (m_wake[i] >= 0) close(m_wake[i]);
    m_listen = m_wake[0] = m_wake[1] = -1;
}

void MiniServer::sendWs(int id, const std::string& text) {
    {
        std::lock_guard<std::mutex> l(m_outLock);
        m_outbox.emplace_back(id, std::make_shared<const std::string>(text));
    }
    if (m_wake[1] >= 0) { char b = 1; (void)!write(m_wake[1], &b, 1); }
}
void MiniServer::broadcastWs(const std::string& text) { sendWs(0, text); }

void MiniServer::drainOutbox() {
    std::vector<std::pair<int, std::shared_ptr<const std::string>>> box;
    {
        std::lock_guard<std::mutex> l(m_outLock);
        box.swap(m_outbox);
    }
    for (auto& m : box) {
        if (m.first == 0) {
            for (auto& kv : m_conns)
                if (kv.second->ws && !kv.second->dead) queueWsFrame(*kv.second, 1, *m.second);
        } else {
            auto it = m_conns.find(m.first);
            if (it != m_conns.end() && it->second->ws && !it->second->dead) queueWsFrame(*it->second, 1, *m.second);
        }
    }
}

void MiniServer::loop() {
    std::vector<pollfd> pfds;
    std::vector<int> ids;
    while (m_run) {
        pfds.clear();
        ids.clear();
        pfds.push_back({ m_listen, POLLIN, 0 });
        pfds.push_back({ m_wake[0], POLLIN, 0 });
        for (auto& kv : m_conns) {
            Conn& c = *kv.second;
            short ev = POLLIN;
            if (c.pending() || c.fileRemain) ev |= POLLOUT;
            pfds.push_back({ c.fd, ev, 0 });
            ids.push_back(kv.first);
        }
        int n = poll(pfds.data(), pfds.size(), 250);
        if (!m_run) break;
        if (n < 0 && errno != EINTR) break;
        if (pfds[1].revents & POLLIN) {
            char b[256];
            while (read(m_wake[0], b, sizeof(b)) > 0) {}
        }
        drainOutbox();
        if (pfds[0].revents & POLLIN) acceptAll();
        for (size_t i = 2; i < pfds.size(); i++) {
            auto it = m_conns.find(ids[i - 2]);
            if (it == m_conns.end()) continue;
            Conn& c = *it->second;
            if (pfds[i].revents & (POLLERR | POLLHUP | POLLNVAL)) c.dead = true;
            if (!c.dead && (pfds[i].revents & POLLIN)) onReadable(c);
            if (!c.dead && (pfds[i].revents & POLLOUT)) onWritable(c);
        }
        // housekeeping: keepalive pings, idle timeouts, slow consumers
        double t = nowMs();
        for (auto& kv : m_conns) {
            Conn& c = *kv.second;
            if (c.dead) continue;
            if (c.ws) {
                if (t - c.lastPing > 15000) { queueWsFrame(c, 9, ""); c.lastPing = t; }
                if (t - c.lastRx > 45000) c.dead = true;       // phone vanished
                if (c.pending() > 2 * 1024 * 1024) c.dead = true; // not reading
            } else if (t - c.lastRx > 60000 && !c.fileRemain) {
                c.dead = true;
            }
        }
        for (auto it = m_conns.begin(); it != m_conns.end();) {
            if (it->second->dead) {
                closeConn(*it->second);
                it = m_conns.erase(it);
            } else {
                ++it;
            }
        }
    }
}

void MiniServer::acceptAll() {
    while (true) {
        int fd = accept(m_listen, nullptr, nullptr);
        if (fd < 0) return;
        if (m_conns.size() >= m_cfg.maxClients) {
            const char* busy = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            (void)!send(fd, busy, strlen(busy), MSG_NOSIGNAL);
            close(fd);
            continue;
        }
        fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
        fcntl(fd, F_SETFD, FD_CLOEXEC);
        int one = 1;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one)); // sync messages are latency sensitive
        auto c = std::make_unique<Conn>();
        c->fd = fd;
        c->id = m_nextId++;
        if (m_nextId > 0x7ffffff0) m_nextId = 1;
        c->lastRx = c->lastPing = nowMs();
        m_conns[c->id] = std::move(c);
    }
}

void MiniServer::closeConn(Conn& c) {
    if (c.ws) {
        m_wsCount--;
        if (onWsClose) onWsClose(c.id);
    }
    if (c.fileFd >= 0) close(c.fileFd);
    close(c.fd);
}

void MiniServer::onReadable(Conn& c) {
    char buf[16384];
    while (true) {
        ssize_t r = recv(c.fd, buf, sizeof(buf), 0);
        if (r > 0) {
            c.in.append(buf, r);
            c.lastRx = nowMs();
            if (c.in.size() > 1024 * 1024) { c.dead = true; return; }
            continue;
        }
        if (r == 0) { c.dead = true; return; }
        if (errno == EAGAIN || errno == EWOULDBLOCK) break;
        if (errno == EINTR) continue;
        c.dead = true;
        return;
    }
    if (c.ws) { handleWsData(c); return; }
    // HTTP: one request at a time; wait until the previous response is out.
    while (!c.dead && !c.ws && !c.fileRemain && !c.pending() && !c.closeAfterWrite) {
        size_t he = c.in.find("\r\n\r\n");
        if (he == std::string::npos) {
            if (c.in.size() > 16384) {
                c.out += "HTTP/1.1 431 Request Header Fields Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                c.closeAfterWrite = true;
            }
            break;
        }
        std::string head = c.in.substr(0, he);
        c.in.erase(0, he + 4);
        HttpRequest req;
        size_t le = head.find("\r\n");
        std::string line = head.substr(0, le);
        size_t s1 = line.find(' '), s2 = line.rfind(' ');
        if (s1 == std::string::npos || s2 == s1) { c.dead = true; return; }
        req.method = line.substr(0, s1);
        std::string target = line.substr(s1 + 1, s2 - s1 - 1);
        req.version = line.substr(s2 + 1);
        size_t q = target.find('?');
        req.path = urlDecode(target.substr(0, q));
        if (q != std::string::npos) req.query = target.substr(q + 1);
        size_t pos = le == std::string::npos ? head.size() : le + 2;
        while (pos < head.size()) {
            size_t e = head.find("\r\n", pos);
            if (e == std::string::npos) e = head.size();
            std::string h = head.substr(pos, e - pos);
            size_t colon = h.find(':');
            if (colon != std::string::npos) req.headers[lower(trim(h.substr(0, colon)))] = trim(h.substr(colon + 1));
            pos = e + 2;
        }
        handleHttp(c, req);
    }
    if (c.pending()) onWritable(c);
}

void MiniServer::handleHttp(Conn& c, const HttpRequest& r) {
    bool keepAlive = r.version == "HTTP/1.1" ? lower(r.header("connection")) != "close"
                                              : lower(r.header("connection")) == "keep-alive";
    auto respond = [&](int status, const std::string& ctype, const std::string& body,
                       const std::vector<std::pair<std::string, std::string>>& extra = {}) {
        std::string h = "HTTP/1.1 " + std::to_string(status) + " " + reason(status) + "\r\n";
        if (!ctype.empty()) h += "Content-Type: " + ctype + "\r\n";
        h += "Content-Length: " + std::to_string(body.size()) + "\r\n";
        for (auto& e : extra) h += e.first + ": " + e.second + "\r\n";
        h += keepAlive ? "Connection: keep-alive\r\n\r\n" : "Connection: close\r\n\r\n";
        c.out += h;
        if (r.method != "HEAD") c.out += body;
        if (!keepAlive) c.closeAfterWrite = true;
    };

    // --- WebSocket upgrade
    if (r.path == "/ws") {
        std::string key = r.header("sec-websocket-key");
        if (r.method != "GET" || key.empty() || lower(r.header("upgrade")) != "websocket") {
            respond(400, "text/plain", "WebSocket only\n");
            return;
        }
        c.out += "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                 "Sec-WebSocket-Accept: " + wsAcceptKey(key) + "\r\n\r\n";
        c.ws = true;
        m_wsCount++;
        if (onWsOpen) onWsOpen(c.id);
        if (!c.in.empty()) handleWsData(c);
        return;
    }
    if (r.method != "GET" && r.method != "HEAD") {
        respond(405, "text/plain", "GET only\n", { { "Allow", "GET, HEAD" } });
        return;
    }
    // --- OS captive-portal probe answers.  On a UniFi guest network the gateway
    // answers the real probe hosts, so these only matter when a client reaches
    // *us* with one of these paths (e.g. a "no router" setup that DNS-redirects
    // everything to the Pi).  "Success" answers make the phone treat the network
    // as online, so the sheet shows Done and the phone stays connected.
    {
        const std::string& p = r.path;
        if (p == "/hotspot-detect.html" || p == "/library/test/success.html") {
            respond(200, "text/html", "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>\n",
                    { { "Cache-Control", "no-store" } });
            return;
        }
        if (p == "/generate_204" || p == "/gen_204") {
            respond(204, "", "", { { "Cache-Control", "no-store" } });
            return;
        }
        if (p == "/connecttest.txt") { respond(200, "text/plain", "Microsoft Connect Test", { { "Cache-Control", "no-store" } }); return; }
        if (p == "/ncsi.txt") { respond(200, "text/plain", "Microsoft NCSI", { { "Cache-Control", "no-store" } }); return; }
        if (p == "/success.txt") { respond(200, "text/plain", "success\n", { { "Cache-Control", "no-store" } }); return; }
        if (p == "/welcome") { respond(302, "", "", { { "Location", "/welcome.html" + (r.query.empty() ? "" : "?" + r.query) } }); return; }
    }
    // --- dynamic routes
    if (onHttp) {
        HttpReply rep;
        if (onHttp(r, rep)) {
            respond(rep.status, rep.contentType, rep.body, rep.extraHeaders);
            return;
        }
    }
    // --- files
    bool audio = r.path.rfind("/audio/", 0) == 0;
    std::string rel = audio ? r.path.substr(7) : (r.path == "/" ? (r.query.empty() ? "welcome.html" : "index.html") : r.path.substr(1));
    const char* mime = mimeFor(ext(rel), audio);
    std::string full = (audio ? m_cfg.musicDir : m_cfg.wwwDir) + "/" + rel;
    struct stat st;
    if (!mime || !safeRelativePath(rel) || stat(full.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) {
        respond(404, "text/plain", "Not found\n");
        return;
    }
    uint64_t size = (uint64_t)st.st_size, a = 0, b = size ? size - 1 : 0;
    int status = 200;
    std::string range = r.header("range");
    if (!range.empty() && range.rfind("bytes=", 0) == 0 && range.find(',') == std::string::npos && size > 0) {
        std::string spec = range.substr(6);
        size_t dash = spec.find('-');
        bool ok = dash != std::string::npos;
        if (ok) {
            std::string sa = spec.substr(0, dash), sb = spec.substr(dash + 1);
            char* e1 = nullptr;
            if (sa.empty()) { // suffix range
                unsigned long long nb = strtoull(sb.c_str(), &e1, 10);
                ok = !sb.empty() && *e1 == 0 && nb > 0;
                if (ok) { if (nb > size) nb = size; a = size - nb; b = size - 1; }
            } else {
                a = strtoull(sa.c_str(), &e1, 10);
                ok = *e1 == 0;
                if (ok && !sb.empty()) { char* e2 = nullptr; b = std::min<uint64_t>(strtoull(sb.c_str(), &e2, 10), size - 1); ok = *e2 == 0; }
                if (ok && (a >= size || a > b)) {
                    respond(416, "text/plain", "", { { "Content-Range", "bytes */" + std::to_string(size) } });
                    return;
                }
            }
        }
        if (ok) status = 206;
        else { a = 0; b = size - 1; }
    }
    int fd = open(full.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd < 0) { respond(403, "text/plain", "Forbidden\n"); return; }
    uint64_t len = size ? b - a + 1 : 0;
    std::string h = "HTTP/1.1 " + std::to_string(status) + " " + reason(status) + "\r\n";
    h += std::string("Content-Type: ") + mime + "\r\nAccept-Ranges: bytes\r\n";
    h += "Content-Length: " + std::to_string(len) + "\r\n";
    if (status == 206) h += "Content-Range: bytes " + std::to_string(a) + "-" + std::to_string(b) + "/" + std::to_string(size) + "\r\n";
    h += audio ? "Cache-Control: public, max-age=86400\r\n" : "Cache-Control: no-store, no-cache, must-revalidate\r\n";
    h += keepAlive ? "Connection: keep-alive\r\n\r\n" : "Connection: close\r\n\r\n";
    c.out += h;
    if (r.method == "HEAD" || len == 0) {
        close(fd);
    } else {
        c.fileFd = fd;
        c.fileOff = a;
        c.fileRemain = len;
    }
    if (!keepAlive) c.closeAfterWrite = true;
}

void MiniServer::pumpFile(Conn& c) {
    // keep at most ~256 KB buffered per connection
    while (c.fileRemain && c.pending() < 256 * 1024) {
        char buf[65536];
        size_t want = (size_t)std::min<uint64_t>(sizeof(buf), c.fileRemain);
        ssize_t r = pread(c.fileFd, buf, want, (off_t)c.fileOff);
        if (r <= 0) { c.dead = true; return; }
        if (c.outOff > 0 && c.outOff == c.out.size()) { c.out.clear(); c.outOff = 0; }
        c.out.append(buf, r);
        c.fileOff += r;
        c.fileRemain -= r;
    }
    if (!c.fileRemain && c.fileFd >= 0) { close(c.fileFd); c.fileFd = -1; }
}

void MiniServer::onWritable(Conn& c) {
    pumpFile(c);
    while (c.pending()) {
        ssize_t w = send(c.fd, c.out.data() + c.outOff, c.pending(), MSG_NOSIGNAL);
        if (w > 0) {
            c.outOff += w;
            if (!c.pending()) pumpFile(c);
            continue;
        }
        if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
        if (w < 0 && errno == EINTR) continue;
        c.dead = true;
        return;
    }
    if (c.outOff > 65536 || (c.outOff && c.outOff == c.out.size())) {
        c.out.erase(0, c.outOff);
        c.outOff = 0;
    }
    if (!c.pending() && !c.fileRemain) {
        if (c.closeAfterWrite) { c.dead = true; return; }
        // next pipelined/keep-alive request may already be buffered
        if (!c.ws && !c.in.empty()) {
            onReadable(c); // recv returns EAGAIN immediately; parses c.in
        }
    }
}

void MiniServer::queueWsFrame(Conn& c, int opcode, const std::string& p) {
    std::string h;
    h += (char)(0x80 | opcode);
    if (p.size() < 126) h += (char)p.size();
    else if (p.size() < 65536) { h += (char)126; h += (char)(p.size() >> 8); h += (char)(p.size() & 0xff); }
    else { h += (char)127; for (int i = 7; i >= 0; i--) h += (char)(((uint64_t)p.size() >> (i * 8)) & 0xff); }
    c.out += h;
    c.out += p;
}

void MiniServer::handleWsData(Conn& c) {
    while (!c.dead) {
        if (c.in.size() < 2) return;
        const uint8_t* d = (const uint8_t*)c.in.data();
        bool fin = d[0] & 0x80;
        int op = d[0] & 0x0f;
        bool masked = d[1] & 0x80;
        uint64_t len = d[1] & 0x7f;
        size_t hl = 2;
        if (len == 126) { if (c.in.size() < 4) return; len = (d[2] << 8) | d[3]; hl = 4; }
        else if (len == 127) { if (c.in.size() < 10) return; len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | d[2 + i]; hl = 10; }
        if (!masked || len > 65536) { c.dead = true; return; } // clients must mask; we only expect small messages
        if (c.in.size() < hl + 4 + len) return;
        const uint8_t* mask = d + hl;
        std::string payload(len, '\0');
        for (uint64_t i = 0; i < len; i++) payload[i] = (char)(d[hl + 4 + i] ^ mask[i & 3]);
        c.in.erase(0, hl + 4 + len);
        switch (op) {
        case 0: // continuation
        case 1: // text
            c.frag += payload;
            if (c.frag.size() > 65536) { c.dead = true; return; }
            if (fin) {
                std::string msg;
                msg.swap(c.frag);
                if (onWsMessage) onWsMessage(c.id, msg);
            }
            break;
        case 2: break; // binary: ignored
        case 8:        // close
            queueWsFrame(c, 8, payload.substr(0, 2));
            c.closeAfterWrite = true;
            return;
        case 9: queueWsFrame(c, 10, payload); break; // ping -> pong
        case 10: break;                              // pong
        default: c.dead = true; return;
        }
    }
}

} // namespace phonesync
