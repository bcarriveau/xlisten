/*
 * fpp-sim: test harness that hosts the REAL plugin source (src/FPPPhoneSync.cpp,
 * SyncCore.cpp, MiniServer.cpp) outside fppd.
 *
 * - shim/ provides the few FPP headers the plugin uses (Plugin.h, MultiSync.h,
 *   log.h, settings.h).  MultiSyncPlugin is copied verbatim from FPP; Plugin.h
 *   has the FPP 10+/master shape, or the FPP 9.5 shape with -DSHIM_FPP9.
 * - Loads the plugin the way fppd does: createPlugin(), then registerApis().
 * - Drives the MultiSyncPlugin callbacks from a scripted simulated show
 *   (--scenario sim, default: Send* callbacks, as on an FPP player) or from real
 *   MultiSync UDP packets on port 32320 (--scenario udp: Received* callbacks,
 *   as on an FPP remote).
 * - Publishes ground truth for tests on ws://127.0.0.1:<truth-port>/ws.
 */
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <map>
#include <mutex>
#include <random>
#include <set>
#include <thread>

#include "MiniServer.h"
#include "MultiSync.h"
#include "Plugin.h"
#include "settings.h"

extern "C" FPPPlugins::Plugin* createPlugin();

MultiSync MultiSync::INSTANCE;

static std::string g_mediaDir = "media";
static std::string g_repoDir = ".";
static std::string g_configFile = "";
std::string shimMediaDir() { return g_mediaDir; }
std::string shimConfigPath(const std::string&) { return g_configFile; }
std::string shimPluginPath(const std::string& rel) {
    // "/fpp-phone-sync/www" -> "<repo>/www"
    size_t p = rel.find('/', 1);
    return g_repoDir + (p == std::string::npos ? std::string("") : rel.substr(p));
}
FPPMode getFPPmode(void) { return PLAYER_MODE; }
const std::string getFPPmodeStr(FPPMode) { return "player (fpp-sim)"; }

static double steadyMs() {
    using namespace std::chrono;
    return duration_cast<duration<double, std::milli>>(steady_clock::now().time_since_epoch()).count();
}

// ---- ground truth ------------------------------------------------------------
struct Truth {
    std::mutex m;
    std::string file;
    bool playing = false;
    double segPos = 0, segT = 0, rate = 1.0;
    double posAt(double t) { return playing ? segPos + (t - segT) / 1000.0 * rate : segPos; }
} g_truth;
static phonesync::MiniServer* g_truthSrv = nullptr;

static void truthLoop(std::atomic<bool>* run) {
    while (*run) {
        std::string j;
        {
            std::lock_guard<std::mutex> l(g_truth.m);
            double t = steadyMs();
            char b[512];
            snprintf(b, sizeof(b), "{\"t\":\"truth\",\"file\":\"%s\",\"playing\":%s,\"pos\":%.4f,\"s\":%.3f}",
                     g_truth.file.c_str(), g_truth.playing ? "true" : "false", g_truth.posAt(t), t);
            j = b;
        }
        if (g_truthSrv && g_truthSrv->clientCount()) g_truthSrv->broadcastWs(j);
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
}

// ---- simulated show ------------------------------------------------------------
struct SimOpts {
    double skewPpm = 300;    // FPP media clock vs steady clock
    double jitterMs = 4;     // callback timing jitter
    double noiseMs = 2;      // reported-position noise
    double quantMs = 0;      // >0: reported position is a staircase of this step (FPP 9.5 SDLOut: 2048 frames = 46.44 ms)
    double steadySec = 0;    // >0: one uninterrupted song-a of this length per loop (long-window filter tests)
    double cbPeriodMs = 25;  // media callback period
    bool once = false;
};

static void runScenario(SimOpts o, std::atomic<bool>* run) {
    auto& ms = MultiSync::INSTANCE;
    std::mt19937 rng(42);
    std::normal_distribution<double> noise(0, o.noiseMs / 1000.0);
    std::uniform_real_distribution<double> jit(-o.jitterMs, o.jitterMs);
    const double rate = 1.0 + o.skewPpm * 1e-6;
    auto sleepMs = [&](double ms_) { std::this_thread::sleep_for(std::chrono::microseconds((long)(ms_ * 1000))); };
    auto setTruth = [&](const std::string& f, bool playing, double pos) {
        std::lock_guard<std::mutex> l(g_truth.m);
        g_truth.file = f; g_truth.playing = playing; g_truth.segPos = pos; g_truth.segT = steadyMs(); g_truth.rate = rate;
    };
    auto truthPos = [&]() { std::lock_guard<std::mutex> l(g_truth.m); return g_truth.posAt(steadyMs()); };
    auto log = [](const char* s) { fprintf(stderr, "[sim %.1f] %s\n", steadyMs() / 1000.0, s); };

    // Play media `f` from `from` for `dur` real seconds, optionally jumping.
    auto playMedia = [&](const std::string& f, double from, double dur, bool sendOpenStart) {
        if (sendOpenStart) {
            for (auto p : ms.getPluginsCopy()) p->SendMediaOpenPacket(f);
            sleepMs(300);
            for (auto p : ms.getPluginsCopy()) p->SendMediaSyncStartPacket(f);
        }
        setTruth(f, true, from);
        double end = steadyMs() + dur * 1000;
        while (*run && steadyMs() < end) {
            double pos = truthPos() + noise(rng);
            if (o.quantMs > 0) { double q = o.quantMs / 1000.0; pos = std::floor(pos / q) * q + q / 2; }
            for (auto p : ms.getPluginsCopy()) p->SendMediaSyncPacket(f, (float)pos);
            sleepMs(o.cbPeriodMs + jit(rng));
        }
    };
    auto stopMedia = [&](const std::string& f) {
        double pos = truthPos();
        setTruth(f, false, pos);
        for (auto p : ms.getPluginsCopy()) p->SendMediaSyncStopPacket(f);
    };

    do {
        if (o.steadySec > 0) {
            log("steady: song-a.mp3");
            playMedia("song-a.mp3", 0.0, o.steadySec, true);
            stopMedia("song-a.mp3");
            sleepMs(1500);
            continue;
        }
        log("song-a.mp3: start");
        playMedia("song-a.mp3", 0.0, 10.0, true);
        if (!*run) break;
        log("song-a.mp3: jump to 40s (seek)");
        playMedia("song-a.mp3", 40.0, 6.0, false);
        if (!*run) break;
        log("song-a.mp3: pause 3s (callbacks stop, as in an FPP pause)");
        { double p = truthPos(); setTruth("song-a.mp3", false, p); sleepMs(3000);
          log("song-a.mp3: resume"); playMedia("song-a.mp3", p, 7.0, false); }
        if (!*run) break;
        stopMedia("song-a.mp3");
        log("gap 1.5s, then playlist moves on to song-b.mp3");
        sleepMs(1500);
        playMedia("song-b.mp3", 0.0, 10.0, true);
        stopMedia("song-b.mp3");
        if (!*run) break;
        log("sequence-only entry song-c.fseq (audio resolved by basename)");
        {
            for (auto p : ms.getPluginsCopy()) p->SendSeqOpenPacket("song-c.fseq");
            sleepMs(200);
            for (auto p : ms.getPluginsCopy()) p->SendSeqSyncStartPacket("song-c.fseq");
            // FPP sends sequence sync every frame; truth follows the seq clock
            setTruth("song-c.mp3", true, 0.0);
            double end = steadyMs() + 9000;
            while (*run && steadyMs() < end) {
                double pos = truthPos();
                int frame = (int)(pos * 40.0); // 25 ms frames
                for (auto p : ms.getPluginsCopy()) p->SendSeqSyncPacket("song-c.fseq", frame, frame / 40.0f);
                sleepMs(25 + jit(rng));
            }
            setTruth("song-c.mp3", false, truthPos());
            for (auto p : ms.getPluginsCopy()) p->SendSeqSyncStopPacket("song-c.fseq");
        }
        log("scenario done");
        sleepMs(1500);
    } while (*run && !o.once);
    if (o.once) {
        fprintf(stderr, "SCENARIO_COMPLETE\n");
    }
}

// ---- real MultiSync over UDP (acting as a remote) -------------------------------
static void runUdp(int port, std::atomic<bool>* run) {
    int s = socket(AF_INET, SOCK_DGRAM, 0);
    int one = 1;
    setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    sockaddr_in a{};
    a.sin_family = AF_INET; a.sin_port = htons(port); a.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(s, (sockaddr*)&a, sizeof(a)) < 0) { perror("bind"); return; }
    ip_mreq mreq{};
    mreq.imr_multiaddr.s_addr = inet_addr("239.70.80.80"); // MULTISYNC_MULTICAST_ADDRESS
    mreq.imr_interface.s_addr = htonl(INADDR_ANY);
    if (setsockopt(s, IPPROTO_IP, IP_ADD_MEMBERSHIP, &mreq, sizeof(mreq)) < 0) perror("IP_ADD_MEMBERSHIP (multicast join; broadcast/unicast still work)");
    timeval tv{0, 200000};
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    fprintf(stderr, "[udp] listening for MultiSync on :%d (+ group 239.70.80.80)\n", port);
    unsigned char buf[1600];
    while (*run) {
        ssize_t n = recv(s, buf, sizeof(buf) - 1, 0);
        if (n < 7 || memcmp(buf, "FPPD", 4) != 0) continue;
        buf[n] = 0;
        uint8_t type = buf[4];
        uint16_t extra = buf[5] | (buf[6] << 8); // little-endian on every FPP platform
        if (type != 1 /*CTRL_PKT_SYNC*/ || extra < 11 || 7 + extra > n) continue;
        uint8_t st = buf[7], ft = buf[8];
        uint32_t frame; float secs;
        memcpy(&frame, buf + 9, 4); memcpy(&secs, buf + 13, 4);
        std::string f((const char*)buf + 17, strnlen((const char*)buf + 17, n - 17));
        for (auto p : MultiSync::INSTANCE.getPluginsCopy()) {
            if (ft == 1) { // SYNC_FILE_MEDIA
                if (st == 3) p->ReceivedMediaOpenPacket(f);
                else if (st == 0) { p->ReceivedMediaSyncStartPacket(f); if (secs > 0) p->ReceivedMediaSyncPacket(f, secs); }
                else if (st == 1) p->ReceivedMediaSyncStopPacket(f);
                else if (st == 2) p->ReceivedMediaSyncPacket(f, secs);
            } else {
                if (st == 3) p->ReceivedSeqOpenPacket(f);
                else if (st == 0) p->ReceivedSeqSyncStartPacket(f);
                else if (st == 1) p->ReceivedSeqSyncStopPacket(f);
                else if (st == 2) p->ReceivedSeqSyncPacket(f, (int)frame, secs);
            }
        }
    }
    close(s);
}

static std::atomic<bool> g_run{true};
static void onSig(int) { g_run = false; }

int main(int argc, char** argv) {
    int udpPort = 32320, truthPort = 8100;
    std::string scenario = "sim";
    SimOpts so;
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        auto next = [&]() { return std::string(i + 1 < argc ? argv[++i] : ""); };
        if (a == "--config") g_configFile = next();
        else if (a == "--media") g_mediaDir = next();
        else if (a == "--repo") g_repoDir = next();
        else if (a == "--scenario") scenario = next();
        else if (a == "--udp-port") udpPort = std::stoi(next());
        else if (a == "--truth-port") truthPort = std::stoi(next());
        else if (a == "--skew-ppm") so.skewPpm = std::stod(next());
        else if (a == "--jitter-ms") so.jitterMs = std::stod(next());
        else if (a == "--quant-ms") so.quantMs = std::stod(next());
        else if (a == "--steady-sec") so.steadySec = std::stod(next());
        else if (a == "--once") so.once = true;
        else {
            fprintf(stderr, "usage: fpp-sim [--config FILE] [--media DIR] [--repo DIR] [--scenario sim|udp] [--once]\n"
                            "               [--truth-port 8100] [--skew-ppm N] [--jitter-ms N]\n"
                            "The plugin's port comes from the config file (Port = \"8099\"), like on FPP.\n");
            return 2;
        }
    }
    signal(SIGINT, onSig);
    signal(SIGTERM, onSig);
    signal(SIGPIPE, SIG_IGN);

    // Load the plugin the way fppd does: createPlugin(), then registerApis().
    auto* plugin = createPlugin();
#ifdef SHIM_FPP9
    dynamic_cast<FPPPlugins::APIProviderPlugin*>(plugin)->registerApis(nullptr);
    fprintf(stderr, "[sim] plugin API: FPP 9.x shape\n");
#else
    dynamic_cast<FPPPlugins::APIProviderPlugin*>(plugin)->registerApis();
    fprintf(stderr, "[sim] plugin API: FPP 10+/master shape\n");
#endif

    phonesync::MiniServer::Config tc;
    tc.port = truthPort;
    phonesync::MiniServer truthSrv(tc);
    std::string err;
    if (!truthSrv.start(&err)) { fprintf(stderr, "truth server: %s\n", err.c_str()); return 1; }
    g_truthSrv = &truthSrv;

    std::thread truth(truthLoop, &g_run);
    fprintf(stderr, "SIM_READY truth ws://127.0.0.1:%d/ws\n", truthPort);
    if (scenario == "udp") {
        runUdp(udpPort, &g_run);
    } else {
        std::this_thread::sleep_for(std::chrono::milliseconds(1500)); // let clients connect
        runScenario(so, &g_run);
        if (!so.once) while (g_run) std::this_thread::sleep_for(std::chrono::milliseconds(200));
    }
    g_run = false;
    truth.join();
    g_truthSrv = nullptr;
    truthSrv.stop();
#ifndef SHIM_FPP9
    plugin->shutdown();
#endif
    delete plugin;
    return 0;
}
