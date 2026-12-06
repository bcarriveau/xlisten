/*
 * phonesync-server: standalone audio/sync server for fpp-phone-sync.
 *
 * Runs on a wired box that is NOT the show player (Home Assistant add-on,
 * any Linux host).  Phones get the same player, WebSocket protocol and
 * music files as from the FPP plugin, but the show Pi only sends timing.
 *
 * Timing inputs (both optional, best one wins):
 *   1. PSYN relay from the FPP plugin (ForwardTo = <this host>:32399) –
 *      player-rate media position (~50/s).          [preferred]
 *   2. Plain FPP MultiSync on UDP 32320 (multicast 239.70.80.80, broadcast
 *      or unicast "remote" = this host) – no plugin on the show Pi needed,
 *      but only ~2 media syncs/s.                   [fallback]
 *
 * HTTPS: the HA add-on terminates TLS in nginx in front of this server
 * (wss:// is proxied to /ws).  This binary only speaks HTTP.
 *
 *   phonesync-server --port 8099 --www ./www --music /media/phonesync
 *                    [--bind 0.0.0.0] [--multisync-port 32320] [--relay-port 32399]
 *                    [--global-offset-ms 0] [--no-multisync]
 *                    [--timeline-window-ms 30000]   (3000 = the 0.5.0 relay smoothing, for comparison)
 */
#include <arpa/inet.h>
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <algorithm>
#include <thread>
#include <unordered_map>
#include <unistd.h>

#include "Forward.h"
#include "RelayIn.h"
#include "Telemetry.h"
#include "MiniServer.h"
#include "SyncCore.h"

#define PHONESYNC_VERSION "0.6.58"

using namespace phonesync;

static std::atomic<bool> g_run{true};
static void onSig(int) { g_run = false; }
static double steadyMs() {
    using namespace std::chrono;
    return duration_cast<duration<double, std::milli>>(steady_clock::now().time_since_epoch()).count();
}
static bool fileExists(const std::string& p) { struct stat st; return stat(p.c_str(), &st) == 0 && S_ISREG(st.st_mode); }

struct Inputs {
    std::atomic<uint64_t> relayPkts{0}, multisyncPkts{0}, multisyncIgnored{0};
    std::atomic<double> lastRelay{-1e18};
};

static int udpSocket(int port, bool joinMulticast) {
    int s = socket(AF_INET, SOCK_DGRAM, 0);
    int one = 1;
    setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    sockaddr_in a{};
    a.sin_family = AF_INET; a.sin_port = htons(port); a.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(s, (sockaddr*)&a, sizeof(a)) < 0) { perror("bind"); close(s); return -1; }
    if (joinMulticast) {
        ip_mreq mreq{};
        mreq.imr_multiaddr.s_addr = inet_addr("239.70.80.80"); // MULTISYNC_MULTICAST_ADDRESS
        mreq.imr_interface.s_addr = htonl(INADDR_ANY);
        if (setsockopt(s, IPPROTO_IP, IP_ADD_MEMBERSHIP, &mreq, sizeof(mreq)) < 0)
            perror("multicast join (broadcast/unicast still work)");
    }
    timeval tv{0, 200000};
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    return s;
}

static void relayLoop(int port, RelayIn* relay, Inputs* in) {
    int s = udpSocket(port, false);
    if (s < 0) return;
    fprintf(stderr, "[phonesync] relay (PSYN v1/v2) on udp :%d\n", port);
    unsigned char buf[1600];
    sockaddr_in peer{}; bool havePeer = false;
    double nextPing = 0;
    while (g_run) {
        double now = steadyMs();
        if (havePeer && now >= nextPing) {   // two-way clock sync with the plugin (it answers only if it speaks v2)
            std::string b = encodeFwd2(relay->makePing(steadyMs()));
            (void)!sendto(s, b.data(), b.size(), MSG_DONTWAIT, (sockaddr*)&peer, sizeof(peer));
            nextPing = now + relay->nextPingDelayMs();
        }
        pollfd pf{ s, POLLIN, 0 };
        int wait = havePeer ? (int)std::max(1.0, std::min(200.0, nextPing - steadyMs())) : 200;
        if (poll(&pf, 1, wait) <= 0) continue;
        sockaddr_in from{}; socklen_t fl = sizeof(from);
        ssize_t n = recvfrom(s, buf, sizeof(buf), MSG_DONTWAIT, (sockaddr*)&from, &fl);
        double arrival = steadyMs();
        FwdPacket p;
        if (n <= 0 || !decodeFwd(buf, (size_t)n, p)) continue;
        if (p.kind != FwdKind::ClockPong) {
            in->relayPkts++;
            in->lastRelay = arrival;
            if (!havePeer || from.sin_addr.s_addr != peer.sin_addr.s_addr || from.sin_port != peer.sin_port) { peer = from; havePeer = true; nextPing = 0; }
        }
        relay->onPacket(p, arrival);
    }
    close(s);
}

// FPP MultiSync wire format (src/MultiSync.h): "FPPD", type, extraDataLen(LE16), then SyncPkt.
static void multisyncLoop(int port, SyncCore* core, Inputs* in) {
    int s = udpSocket(port, true);
    if (s < 0) return;
    fprintf(stderr, "[phonesync] FPP MultiSync on udp :%d (+ group 239.70.80.80)\n", port);
    unsigned char buf[1600];
    while (g_run) {
        ssize_t n = recv(s, buf, sizeof(buf) - 1, 0);
        if (n < 7 || memcmp(buf, "FPPD", 4) != 0) continue;
        buf[n] = 0;
        uint8_t type = buf[4];
        uint16_t extra = buf[5] | (buf[6] << 8);
        if (type != 1 /*CTRL_PKT_SYNC*/ || extra < 11 || 7 + extra > n) continue;
        // The relay carries the same show at ~25x the rate; don't mix sources.
        if (steadyMs() - in->lastRelay.load() < 3000) { in->multisyncIgnored++; continue; }
        in->multisyncPkts++;
        uint8_t st = buf[7], ft = buf[8];
        uint32_t frame; float secs;
        memcpy(&frame, buf + 9, 4); memcpy(&secs, buf + 13, 4);
        std::string f((const char*)buf + 17, strnlen((const char*)buf + 17, n - 17));
        if (ft == 1) { // SYNC_FILE_MEDIA
            if (st == 3) core->mediaOpen(f);
            else if (st == 0) { core->mediaStart(f); if (secs > 0) core->mediaSync(f, secs); }
            else if (st == 1) core->mediaStop(f);
            else if (st == 2) core->mediaSync(f, secs);
        } else {
            if (st == 3) core->seqOpen(f);
            else if (st == 0) core->seqStart(f);
            else if (st == 1) core->seqStop(f);
            else if (st == 2) core->seqSync(f, (int)frame, secs);
        }
    }
    close(s);
}

int main(int argc, char** argv) {
    MiniServer::Config cfg;
    int msPort = 32320, relayPort = 32399, globalOffsetMs = 0;
    bool multisync = true;
    double tlWindowMs = 30000;
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        auto next = [&]() { return std::string(i + 1 < argc ? argv[++i] : ""); };
        if (a == "--port") cfg.port = std::stoi(next());
        else if (a == "--bind") cfg.bindAddr = next();
        else if (a == "--www") cfg.wwwDir = next();
        else if (a == "--music") cfg.musicDir = next();
        else if (a == "--multisync-port") msPort = std::stoi(next());
        else if (a == "--relay-port") relayPort = std::stoi(next());
        else if (a == "--global-offset-ms") globalOffsetMs = std::stoi(next());
        else if (a == "--max-clients") cfg.maxClients = (size_t)std::stoul(next());
        else if (a == "--no-multisync") multisync = false;
        else if (a == "--timeline-window-ms") tlWindowMs = std::stod(next());
        else if (a == "--version") { printf("%s\n", PHONESYNC_VERSION); return 0; }
        else { fprintf(stderr, "unknown option %s\n", a.c_str()); return 2; }
    }
    if (cfg.wwwDir.empty() || cfg.musicDir.empty()) { fprintf(stderr, "--www and --music are required\n"); return 2; }
    signal(SIGINT, onSig); signal(SIGTERM, onSig); signal(SIGPIPE, SIG_IGN);

    SyncCore core(steadyMs);
    RelayIn relay(&core, tlWindowMs);
    std::string music = cfg.musicDir;
    core.setSequenceAudioResolver([music](const std::string& seq) {
        std::string base = seq;
        size_t sl = base.rfind('/'); if (sl != std::string::npos) base = base.substr(sl + 1);
        size_t d = base.rfind('.'); if (d != std::string::npos) base = base.substr(0, d);
        static const char* exts[] = { "mp3", "m4a", "aac", "ogg", "wav", "flac", "MP3", "M4A", "WAV" };
        for (auto e : exts) {
            std::string f = base + "." + e;
            if (safeRelativePath(f) && fileExists(music + "/" + f)) return f;
        }
        return std::string();
    });
    Inputs in;
    MiniServer srv(cfg);
    srv.log = [](const std::string& m) { fprintf(stderr, "[phonesync] %s\n", m.c_str()); };
    core.setBroadcast([&srv](const std::string& j) { srv.broadcastWs(j); });
    srv.onWsOpen = [&](int id) {
        srv.sendWs(id, core.helloJson("audio/", PHONESYNC_VERSION, globalOffsetMs));
        srv.sendWs(id, core.snapshotJson());
    };
    Telemetry tel;
    // Bound application-level WebSocket requests (normal client: ~5/s at startup).
    struct MsgBudget { double last = 0, tokens = 60; };
    std::unordered_map<int, MsgBudget> budgets;
    srv.onWsClose = [&](int id) { tel.drop(id); budgets.erase(id); };
    srv.onWsMessage = [&](int id, const std::string& msg) {
        auto& budget = budgets[id]; const double now = steadyMs();
        budget.tokens = std::min(60.0, budget.tokens + std::max(0.0, now - budget.last) * 0.03);
        budget.last = now;
        if (budget.tokens < 1 || msg.size() > 16384) return;
        budget.tokens -= 1;
        if (tel.maybe(id, msg)) return;
        std::string r = core.handleClientMessage(msg);
        if (!r.empty()) srv.sendWs(id, r);
    };
    srv.onHttp = [&](const HttpRequest& r, HttpReply& rep) {
        if (r.path == "/debug/callbacks.json") {
            rep.contentType = "application/json";
            rep.extraHeaders.push_back({ "Cache-Control", "no-store" });
            size_t n = 400, qp = r.query.find("n=");
            if (qp != std::string::npos) n = (size_t)std::max(1, std::min(6000, atoi(r.query.c_str() + qp + 2)));
            rep.body = core.recentCallbacksJson(n);
            return true;
        }
        if (r.path != "/status.json") return false;
        rep.contentType = "application/json";
        rep.extraHeaders.push_back({ "Cache-Control", "no-store" });
        rep.extraHeaders.push_back({ "Access-Control-Allow-Origin", "*" });
        double sinceRelay = steadyMs() - in.lastRelay.load();
        std::string src = sinceRelay < 3000 ? "relay" : (in.multisyncPkts ? "multisync" : "none");
        rep.body = "{\"version\":\"" PHONESYNC_VERSION "\",\"server\":\"standalone\",\"clients\":" + std::to_string(srv.clientCount()) +
                   ",\"globalOffsetMs\":" + std::to_string(globalOffsetMs) +
                   ",\"callbacks\":" + std::to_string(core.callbackCount()) +
                   ",\"cbStats\":" + core.cbStatsJson() +
                   ",\"input\":{\"active\":\"" + src + "\",\"relayPackets\":" + std::to_string(in.relayPkts.load()) +
                   ",\"multisyncPackets\":" + std::to_string(in.multisyncPkts.load()) +
                   ",\"multisyncIgnoredWhileRelay\":" + std::to_string(in.multisyncIgnored.load()) + "}" +
                   ",\"relay\":" + relay.json(steadyMs()) +
                   ",\"phones\":" + tel.json() +
                   ",\"multiSyncSending\":true,\"state\":" + core.snapshotJson([&](const std::string& file) { return audioFileAvailable(music, file); }) + "}";
        return true;
    };
    std::string err;
    if (!srv.start(&err)) { fprintf(stderr, "[phonesync] cannot start HTTP on %s:%d: %s\n", cfg.bindAddr.c_str(), cfg.port, err.c_str()); return 1; }
    fprintf(stderr, "[phonesync] %s: http on %s:%d, www=%s, music=%s\n", PHONESYNC_VERSION, cfg.bindAddr.c_str(), cfg.port,
            cfg.wwwDir.c_str(), cfg.musicDir.c_str());
    std::thread tr(relayLoop, relayPort, &relay, &in);
    std::thread tm;
    if (multisync) tm = std::thread(multisyncLoop, msPort, &core, &in);
    fprintf(stderr, "PHONESYNC_READY\n");
    while (g_run) std::this_thread::sleep_for(std::chrono::milliseconds(200));
    tr.join();
    if (tm.joinable()) tm.join();
    srv.stop();
    return 0;
}
