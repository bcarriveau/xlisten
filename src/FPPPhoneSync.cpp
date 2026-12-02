/*
 * fpp-phone-sync: FPP C++ plugin  (FPP 9.5 .. 10.x / master)
 *
 * Registers as a MultiSyncPlugin (same pattern as FalconChristmas/fpp-LoRa),
 * turns the callbacks into a timeline anchor (SyncCore) and pushes it to
 * phones over a WebSocket served by the plugin's own small HTTP server
 * (MiniServer) on a dedicated port (default 8099):
 *
 *     http://<fpp>:8099/              visitor web player
 *     ws://<fpp>:8099/ws              sync channel
 *     http://<fpp>:8099/audio/<file>  show audio from <media>/music (Range-capable)
 *
 * Why its own server: FPP 9.x has no plugin WebSocket API (libhttpserver),
 * FPP 10.0-10.3 has drogon but no plugin WebSocket, and only 10.4+ has
 * registerPluginWebSocket().  One transport that works everywhere is simpler
 * and also lets a visitor network be firewalled down to this one port.
 *
 * API differences handled here (see docs/02-fpp-versions.md):
 *   FPP 9.x : APIProviderPlugin::registerApis(httpserver::webserver*), no
 *             Plugin::shutdown(), no FPP_PLUGIN_API_VERSION, plugins are only
 *             torn down at fppd exit (destructor).
 *   FPP 10+ : registerApis() without arguments, virtual shutdown(),
 *             FPP_PLUGIN_API_VERSION (6 on master), optional unload support.
 */
#include <algorithm>
#include <functional>
#include <map>
#include <string>
#include <vector>
#if __has_include(<jsoncpp/json/json.h>)
#include <jsoncpp/json/json.h> // FPP 9.x headers use Json::Value without including it
#elif __has_include(<json/json.h>)
#include <json/json.h>
#endif

#include <chrono>
#include <cstdio>
#include <fstream>
#include <mutex>
#include <sstream>
#include <sys/stat.h>

#include "Plugin.h"
#include "MultiSync.h"
#include "log.h"
#include "settings.h"

#include "MiniServer.h"
#include "SyncCore.h"

#if defined(FPP_PLUGIN_API_VERSION) && FPP_PLUGIN_API_VERSION >= 6
#define PHONESYNC_FPP10_API 1 // registerApis(), shutdown(), unload support
#else
#define PHONESYNC_FPP10_API 0 // FPP 9.x: registerApis(httpserver::webserver*)
#endif

#define PHONESYNC_PLUGIN_NAME "fpp-phone-sync"
#define PHONESYNC_VERSION "0.2.0"

namespace {

double steadyMs() {
    using namespace std::chrono;
    return duration_cast<duration<double, std::milli>>(steady_clock::now().time_since_epoch()).count();
}

bool fileExists(const std::string& p) {
    struct stat st;
    return stat(p.c_str(), &st) == 0 && S_ISREG(st.st_mode);
}

// config/plugin.fpp-phone-sync uses FPP's plugin settings format:  Key = "value"
std::map<std::string, std::string> readPluginSettings(const std::string& path) {
    std::map<std::string, std::string> out;
    std::ifstream f(path);
    std::string line;
    while (std::getline(f, line)) {
        size_t eq = line.find('=');
        if (eq == std::string::npos) continue;
        auto trim = [](std::string s) {
            size_t a = s.find_first_not_of(" \t\""), b = s.find_last_not_of(" \t\"\r");
            return a == std::string::npos ? std::string() : s.substr(a, b - a + 1);
        };
        out[trim(line.substr(0, eq))] = trim(line.substr(eq + 1));
    }
    return out;
}

int toInt(const std::map<std::string, std::string>& m, const std::string& k, int def) {
    auto it = m.find(k);
    if (it == m.end() || it->second.empty()) return def;
    try { return std::stoi(it->second); } catch (...) { return def; }
}

} // namespace

class PhoneSyncPlugin : public FPPPlugin, public MultiSyncPlugin {
public:
    PhoneSyncPlugin() :
        FPPPlugin(PHONESYNC_PLUGIN_NAME),
        m_core(steadyMs) {
        auto s = readPluginSettings(FPP_DIR_CONFIG("/plugin." PHONESYNC_PLUGIN_NAME));
        m_port = toInt(s, "Port", 8099);
        m_globalOffsetMs = toInt(s, "GlobalOffsetMs", 0);
        m_enabled = toInt(s, "Enabled", 1) != 0;
        m_musicDir = FPP_DIR_MEDIA("/music");
        m_wwwDir = FPP_DIR_PLUGIN("/" PHONESYNC_PLUGIN_NAME "/www");
        m_core.setSequenceAudioResolver([this](const std::string& seq) { return resolveSeqAudio(seq); });
    }
    virtual ~PhoneSyncPlugin() {
        stopAll(); // FPP 9.x has no shutdown(): this runs at fppd exit
    }

#if PHONESYNC_FPP10_API
    virtual void registerApis() override { startAll(); }
    virtual std::function<bool()> shutdown() override {
        stopAll();
        return nullptr; // our thread is joined; nothing left in flight
    }
#else
    virtual void registerApis(httpserver::webserver* m_ws) override { startAll(); }
#endif

    // ---- MultiSyncPlugin: player side (this FPP is sending MultiSync) -----
    // fppd calls these BEFORE its own wire rate-limiting: sequence sync every
    // output frame (20-40 Hz), media sync on every media Process() tick.
    // Requires FPP setting "MultiSyncEnabled" (Send MultiSync) on a player.
    virtual void SendMediaOpenPacket(const std::string& f) override { m_core.mediaOpen(f); }
    virtual void SendMediaSyncStartPacket(const std::string& f) override { m_core.mediaStart(f); }
    virtual void SendMediaSyncStopPacket(const std::string& f) override { m_core.mediaStop(f); }
    virtual void SendMediaSyncPacket(const std::string& f, float s) override { m_core.mediaSync(f, s); }
    virtual void SendSeqOpenPacket(const std::string& f) override { m_core.seqOpen(f); }
    virtual void SendSeqSyncStartPacket(const std::string& f) override { m_core.seqStart(f); }
    virtual void SendSeqSyncStopPacket(const std::string& f) override { m_core.seqStop(f); }
    virtual void SendSeqSyncPacket(const std::string& f, int fr, float s) override { m_core.seqSync(f, fr, s); }

    // ---- MultiSyncPlugin: remote side (sync packets received) -------------
    // seconds already have this remote's "remoteOffset" setting applied.
    virtual void ReceivedMediaOpenPacket(const std::string& f) override { m_core.mediaOpen(f); }
    virtual void ReceivedMediaSyncStartPacket(const std::string& f) override { m_core.mediaStart(f); }
    virtual void ReceivedMediaSyncStopPacket(const std::string& f) override { m_core.mediaStop(f); }
    virtual void ReceivedMediaSyncPacket(const std::string& f, float s) override { m_core.mediaSync(f, s); }
    virtual void ReceivedSeqOpenPacket(const std::string& f) override { m_core.seqOpen(f); }
    virtual void ReceivedSeqSyncStartPacket(const std::string& f) override { m_core.seqStart(f); }
    virtual void ReceivedSeqSyncStopPacket(const std::string& f) override { m_core.seqStop(f); }
    virtual void ReceivedSeqSyncPacket(const std::string& f, int fr, float s) override { m_core.seqSync(f, fr, s); }

private:
    void startAll() {
        if (m_started || !m_enabled) {
            if (!m_enabled) LogInfo(VB_PLUGIN, "fpp-phone-sync: disabled in settings\n");
            return;
        }
        phonesync::MiniServer::Config cfg;
        cfg.port = m_port;
        cfg.wwwDir = m_wwwDir;
        cfg.musicDir = m_musicDir;
        m_server.reset(new phonesync::MiniServer(cfg));
        auto* srv = m_server.get();
        m_core.setBroadcast([srv](const std::string& j) { srv->broadcastWs(j); });
        srv->onWsOpen = [this, srv](int id) {
            srv->sendWs(id, m_core.helloJson("audio/", PHONESYNC_VERSION, m_globalOffsetMs));
            srv->sendWs(id, m_core.snapshotJson());
        };
        srv->onWsMessage = [this, srv](int id, const std::string& msg) {
            std::string reply = m_core.handleClientMessage(msg);
            if (!reply.empty()) srv->sendWs(id, reply);
        };
        srv->onHttp = [this, srv](const phonesync::HttpRequest& r, phonesync::HttpReply& rep) {
            if (r.path == "/debug/callbacks.json") {
                rep.contentType = "application/json";
                rep.extraHeaders.push_back({ "Cache-Control", "no-store" });
                size_t n = 400;
                size_t qp = r.query.find("n=");
                if (qp != std::string::npos) n = (size_t)std::max(1, std::min(6000, atoi(r.query.c_str() + qp + 2)));
                rep.body = m_core.recentCallbacksJson(n);
                return true;
            }
            if (r.path != "/status.json") return false;
            rep.contentType = "application/json";
            rep.extraHeaders.push_back({ "Cache-Control", "no-store" });
            rep.extraHeaders.push_back({ "Access-Control-Allow-Origin", "*" }); // FPP status page is on port 80
            rep.body = "{\"version\":\"" PHONESYNC_VERSION "\",\"clients\":" + std::to_string(srv->clientCount()) +
                       ",\"callbacks\":" + std::to_string(m_core.callbackCount()) +
                       ",\"cbStats\":" + m_core.cbStatsJson() +
                       ",\"multiSyncSending\":" + (MultiSync::INSTANCE.isMultiSyncEnabled() ? "true" : "false") +
                       ",\"state\":" + m_core.snapshotJson() + "}";
            return true;
        };
        std::string err;
        if (!srv->start(&err)) {
            LogErr(VB_PLUGIN, "fpp-phone-sync: could not start web server: %s\n", err.c_str());
            m_server.reset();
            return;
        }
        // Like fpp-LoRa: register with MultiSync from registerApis(), when
        // fppd is up.  (FPP 9.x keeps the plugin list unlocked, so this must
        // happen during startup, which it does.)
        MultiSync::INSTANCE.addMultiSyncPlugin(this);
        m_started = true;
        LogInfo(VB_PLUGIN, "fpp-phone-sync %s: listening on port %d (mode %s, MultiSync send %s), music=%s\n",
                PHONESYNC_VERSION, m_port, getFPPmodeStr(getFPPmode()).c_str(),
                MultiSync::INSTANCE.isMultiSyncEnabled() ? "on" : "off", m_musicDir.c_str());
        if (getFPPmode() == PLAYER_MODE && !MultiSync::INSTANCE.isMultiSyncEnabled())
            LogWarn(VB_PLUGIN, "fpp-phone-sync: enable 'Send MultiSync' (MultiSyncEnabled) or no sync callbacks arrive\n");
    }

    void stopAll() {
        if (m_started) {
            MultiSync::INSTANCE.removeMultiSyncPlugin(this);
            m_started = false;
        }
        m_core.setBroadcast(nullptr);
        if (m_server) {
            m_server->stop();
            m_server.reset();
        }
    }

    // Sequence-only playlists: play <music>/<seq basename>.<ext> if present.
    std::string resolveSeqAudio(const std::string& seq) {
        std::string base = seq;
        size_t d = base.rfind('.');
        if (d != std::string::npos) base = base.substr(0, d);
        static const char* exts[] = { "mp3", "m4a", "aac", "ogg", "wav", "flac", "MP3", "M4A", "WAV" };
        for (auto e : exts) {
            std::string f = base + "." + e;
            if (phonesync::safeRelativePath(f) && fileExists(m_musicDir + "/" + f)) return f;
        }
        return "";
    }

    phonesync::SyncCore m_core;
    std::unique_ptr<phonesync::MiniServer> m_server;
    std::string m_musicDir, m_wwwDir;
    int m_port = 8099;
    int m_globalOffsetMs = 0;
    bool m_enabled = true;
    bool m_started = false;
};

#if PHONESYNC_FPP10_API
// Safe to dlclose() on unload (FPP 10+): shutdown() joins our only thread,
// we register no FPP commands, routes, timers or CurlManager requests.
FPP_PLUGIN_SUPPORTS_UNLOAD()
#endif

extern "C" {
FPPPlugins::Plugin* createPlugin() {
    return new PhoneSyncPlugin();
}
}
