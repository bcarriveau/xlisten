#pragma once
/*
 * "PSYN" relay packets: the FPP plugin on the show player forwards its
 * in-process MultiSync callbacks (~100/s media on FPP 9.5, rate-limited to ~50/s)
 * to a separate audio server (e.g. the Home Assistant add-on) over UDP.
 * Plain MultiSync on the wire only carries ~2 media syncs/s.
 *
 * v1 (<= 0.4.x), 20-byte header:
 *   0 "PSYN"  4 u8 version=1  5 u8 kind  6 u16 reserved  8 f64 seconds  16 i32 frame  20 file\0
 *
 * v2 (0.5.0), 48-byte header, all little-endian:
 *   0 "PSYN"  4 u8 version=2  5 u8 kind  6 u16 flags (bit0: rate is known)
 *   8 f64 seconds  16 i32 frame
 *  20 u32 seq        per-sender packet counter (loss / reorder / duplicate detection)
 *  24 u32 boot       random per plugin start (FPP restart detection)
 *  28 u32 instance   +1 per media/sequence open or file change (playback instance)
 *  32 u32 source     hash of the sender's host name
 *  36 f64 sendMs     sender's monotonic clock (steady_clock, ms) when the callback ran
 *  44 f32 rate       media playback rate (1 if unknown)
 *  48 ...            file name \0 (ClockPong: f64 t2 instead)
 *
 * Clock sync (two-way, v2 only): the server sends ClockPing (seconds = server send time t1,
 * seq = id) to the address the relay packets come from; the plugin answers immediately with
 * ClockPong (seconds = t1, seq = id, sendMs = t3 = plugin send time, f64 t2 = plugin receive
 * time).  The server maps FPP send times to its own clock and so removes Wi-Fi transit jitter.
 *
 * Compatibility: the plugin sends v1 until it has been pinged by a v2 server in the last 30 s,
 * so a new plugin works with an old server and vice versa (an old server never pings).
 */
#include <arpa/inet.h>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <netdb.h>
#include <random>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace phonesync {

enum class FwdKind : uint8_t { MediaOpen = 1, MediaStart = 2, MediaStop = 3, MediaSync = 4,
                               SeqOpen = 5, SeqStart = 6, SeqStop = 7, SeqSync = 8,
                               ClockPing = 9, ClockPong = 10 };

struct FwdPacket {
    int ver = 1; FwdKind kind = FwdKind::MediaSync; uint16_t flags = 0;
    double seconds = 0; int32_t frame = -1; std::string file;
    uint32_t seq = 0, boot = 0, instance = 0, source = 0;
    double sendMs = 0; float rate = 1; double t2 = 0;   // t2: ClockPong only
};

static const size_t kFwdV2Header = 48;

inline std::string encodeFwd(FwdKind k, const std::string& file, double seconds, int32_t frame) {
    std::string b(20, '\0');
    memcpy(&b[0], "PSYN", 4);
    b[4] = 1; b[5] = (char)k;
    memcpy(&b[8], &seconds, 8);   // little-endian on every FPP / HA platform
    memcpy(&b[16], &frame, 4);
    b += file.substr(0, 1200);
    b += '\0';
    return b;
}

inline std::string encodeFwd2(const FwdPacket& p) {
    std::string b(kFwdV2Header, '\0');
    memcpy(&b[0], "PSYN", 4);
    b[4] = 2; b[5] = (char)p.kind;
    memcpy(&b[6], &p.flags, 2);
    memcpy(&b[8], &p.seconds, 8);
    memcpy(&b[16], &p.frame, 4);
    memcpy(&b[20], &p.seq, 4); memcpy(&b[24], &p.boot, 4); memcpy(&b[28], &p.instance, 4); memcpy(&b[32], &p.source, 4);
    memcpy(&b[36], &p.sendMs, 8);
    memcpy(&b[44], &p.rate, 4);
    if (p.kind == FwdKind::ClockPong) { std::string t(8, '\0'); memcpy(&t[0], &p.t2, 8); b += t; }
    else { b += p.file.substr(0, 1200); b += '\0'; }
    return b;
}

inline bool decodeFwd(const unsigned char* d, size_t n, FwdPacket& out) {
    if (n < 21 || memcmp(d, "PSYN", 4) != 0) return false;
    out = FwdPacket();
    out.ver = d[4];
    out.kind = (FwdKind)d[5];
    if (out.ver == 1) {
        memcpy(&out.seconds, d + 8, 8);
        memcpy(&out.frame, d + 16, 4);
        out.file.assign((const char*)d + 20, strnlen((const char*)d + 20, n - 20));
        return out.kind >= FwdKind::MediaOpen && out.kind <= FwdKind::SeqSync;
    }
    if (out.ver != 2 || n < kFwdV2Header) return false;
    memcpy(&out.flags, d + 6, 2);
    memcpy(&out.seconds, d + 8, 8);
    memcpy(&out.frame, d + 16, 4);
    memcpy(&out.seq, d + 20, 4); memcpy(&out.boot, d + 24, 4); memcpy(&out.instance, d + 28, 4); memcpy(&out.source, d + 32, 4);
    memcpy(&out.sendMs, d + 36, 8);
    memcpy(&out.rate, d + 44, 4);
    if (out.kind == FwdKind::ClockPong) { if (n < kFwdV2Header + 8) return false; memcpy(&out.t2, d + kFwdV2Header, 8); }
    else if (n > kFwdV2Header) out.file.assign((const char*)d + kFwdV2Header, strnlen((const char*)d + kFwdV2Header, n - kFwdV2Header));
    return out.kind >= FwdKind::MediaOpen && out.kind <= FwdKind::ClockPong;
}

inline double fwdSteadyMs() {
    using namespace std::chrono;
    return duration_cast<duration<double, std::milli>>(steady_clock::now().time_since_epoch()).count();
}

// Sender on the FPP side ("host" or "host:port").  A small thread answers the server's
// clock pings immediately (so the measured round trip is the network, not our callback rate).
class FwdSender {
public:
    // forceV1: never switch to v2 (setting ForwardProtocol = 1)
    bool open(const std::string& spec, int defPort = 32399, bool forceV1 = false) {
        close();
        std::string host = spec; int port = defPort;
        size_t c = spec.rfind(':');
        if (c != std::string::npos) { host = spec.substr(0, c); port = atoi(spec.c_str() + c + 1); }
        addrinfo hints{}, *res = nullptr;
        hints.ai_family = AF_INET; hints.ai_socktype = SOCK_DGRAM;
        if (getaddrinfo(host.c_str(), std::to_string(port).c_str(), &hints, &res) != 0 || !res) return false;
        memcpy(&m_addr, res->ai_addr, sizeof(m_addr));
        freeaddrinfo(res);
        m_fd = socket(AF_INET, SOCK_DGRAM, 0);
        if (m_fd < 0) return false;
        m_forceV1 = forceV1;
        std::random_device rd;
        m_boot = (uint32_t)rd() ^ (uint32_t)fwdSteadyMs() ^ ((uint32_t)getpid() << 16);
        if (!m_boot) m_boot = 1;
        char hn[256] = {0}; gethostname(hn, sizeof(hn) - 1);
        uint32_t h = 2166136261u; for (const char* p = hn; *p; ++p) { h ^= (uint8_t)*p; h *= 16777619u; }
        m_source = h;
        timeval tv{0, 200000};
        setsockopt(m_fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
        m_run = true;
        m_thr = std::thread([this] { echoLoop(); });
        return true;
    }
    void send(FwdKind k, const std::string& f, double s, int32_t fr = -1) {
        if (m_fd < 0) return;
        double now = fwdSteadyMs();
        std::string b;
        {
            std::lock_guard<std::mutex> l(m_mu);
            // one playback instance per media/sequence open, tracked separately for the media and the
            // sequence stream (a playlist entry with both makes FPP interleave the two callbacks)
            bool isSeq = k == FwdKind::SeqOpen || k == FwdKind::SeqStart || k == FwdKind::SeqSync || k == FwdKind::SeqStop;
            uint32_t& inst = isSeq ? m_instSeq : m_instMedia;
            std::string& last = isSeq ? m_lastSeqFile : m_lastMediaFile;
            if (k == FwdKind::MediaOpen || k == FwdKind::SeqOpen || f != last || inst == 0) { inst = ++m_instance; last = f; }
            if (v2Locked(now)) {
                FwdPacket p; p.kind = k; p.seconds = s; p.frame = fr; p.file = f;
                p.seq = ++m_seq; p.boot = m_boot; p.instance = inst; p.source = m_source;
                p.sendMs = now; p.rate = 1.0f; p.flags = 0;   // FPP's sync callbacks carry no rate
                b = encodeFwd2(p);
            } else b = encodeFwd(k, f, s, fr);
        }
        (void)!sendto(m_fd, b.data(), b.size(), MSG_DONTWAIT, (sockaddr*)&m_addr, sizeof(m_addr));
    }
    void close() {
        m_run = false;
        if (m_thr.joinable()) m_thr.join();
        if (m_fd >= 0) ::close(m_fd);
        m_fd = -1;
    }
    bool ok() const { return m_fd >= 0; }
    bool v2Active() { std::lock_guard<std::mutex> l(m_mu); return v2Locked(fwdSteadyMs()); }
    ~FwdSender() { close(); }
private:
    bool v2Locked(double now) const { return !m_forceV1 && now - m_lastPing < 30000.0; }
    void echoLoop() {
        unsigned char buf[256];
        while (m_run) {
            sockaddr_in from{}; socklen_t fl = sizeof(from);
            ssize_t n = recvfrom(m_fd, buf, sizeof(buf), 0, (sockaddr*)&from, &fl);
            if (n <= 0) continue;
            double t2 = fwdSteadyMs();
            FwdPacket q;
            if (!decodeFwd(buf, (size_t)n, q) || q.kind != FwdKind::ClockPing || m_forceV1) continue;
            FwdPacket p; p.kind = FwdKind::ClockPong; p.seconds = q.seconds; p.seq = q.seq; p.t2 = t2;
            {
                std::lock_guard<std::mutex> l(m_mu);
                m_lastPing = t2;
                p.boot = m_boot; p.source = m_source; p.instance = m_instance;
            }
            p.sendMs = fwdSteadyMs();
            std::string b = encodeFwd2(p);
            (void)!sendto(m_fd, b.data(), b.size(), MSG_DONTWAIT, (sockaddr*)&from, fl);
        }
    }
    int m_fd = -1;
    sockaddr_in m_addr{};
    std::mutex m_mu;
    std::thread m_thr;
    std::atomic<bool> m_run{false};
    bool m_forceV1 = false;
    uint32_t m_seq = 0, m_boot = 0, m_instance = 0, m_source = 0;
    uint32_t m_instMedia = 0, m_instSeq = 0;
    std::string m_lastMediaFile, m_lastSeqFile;
    double m_lastPing = -1e18;
};

} // namespace phonesync
