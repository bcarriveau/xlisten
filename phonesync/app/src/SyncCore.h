#pragma once
/*
 * fpp-phone-sync: SyncCore
 *
 * Pure C++17, no FPP or drogon dependencies, so the exact same code runs
 * inside fppd (FPPPhoneSync.cpp) and inside the test harness (harness/fpp-sim).
 *
 * It turns the MultiSyncPlugin callback stream (high rate, jittery, sometimes
 * missing a Start/Open) into a compact "timeline anchor":
 *
 *     the show file F was at position `pos` seconds at server time `at` ms
 *
 * which every phone can extrapolate on its own after estimating the
 * server<->phone clock offset (NTP-style ping/pong, see handleClientMessage).
 *
 * Thread-safety: all public methods lock an internal mutex.  The broadcast
 * callback is invoked OUTSIDE the lock.
 */
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <vector>

namespace phonesync {

struct SyncCoreConfig {
    // Callback position differs from the extrapolated anchor by more than this
    // -> treat as a seek/jump: re-anchor hard and bump the epoch.
    double jumpThresholdSec = 0.150;
    // Smoothing gain for small errors (0..1).  Each callback moves the anchor
    // this fraction of the way to the reported position, which filters the
    // jitter between "when the callback ran" and "where the media really is".
    double smoothingAlpha = 0.10;
    // Minimum spacing of heartbeat broadcasts driven by callbacks (ms).
    double heartbeatMs = 250.0;
    // A sequence callback only drives audio if no media callback was seen for
    // this long (ms); media is the authoritative audio clock.
    double mediaPreferenceMs = 1500.0;
};

class SyncCore {
public:
    using ClockFn = std::function<double()>;                       // server ms (monotonic)
    using BroadcastFn = std::function<void(const std::string&)>;   // JSON to all clients
    using ResolveFn = std::function<std::string(const std::string&)>; // seq name -> audio file ("" = none)

    explicit SyncCore(ClockFn clock, SyncCoreConfig cfg = {});

    void setBroadcast(BroadcastFn fn);
    void setSequenceAudioResolver(ResolveFn fn);

    // --- feed from MultiSyncPlugin callbacks (Send* on a player, Received* on a remote)
    void mediaOpen(const std::string& file);
    void mediaStart(const std::string& file);
    void mediaStop(const std::string& file);
    void mediaSync(const std::string& file, double seconds);
    void seqOpen(const std::string& file);
    void seqStart(const std::string& file);
    void seqStop(const std::string& file);
    void seqSync(const std::string& file, int frame, double seconds);
    // Same, for a position that is already a smoothed estimate for "now" (relay with FPP clock
    // sync, see RelayIn.h): anchor exactly instead of the alpha smoothing meant for raw callbacks.
    void mediaSyncEstimated(const std::string& file, double seconds);
    void seqSyncEstimated(const std::string& file, int frame, double seconds);
    void blank();

    // Current state as JSON (sent to a client right after it connects).
    std::string snapshotJson(const std::function<bool(const std::string&)>& audioCheck = {});
    std::string helloJson(const std::string& audioBase, const std::string& version, int globalOffsetMs = 0);

    // Handle one text message from a client.  Returns the reply ("" = none).
    // Supported: {"t":"ping","id":N,"c":<client ms>} -> {"t":"pong",...,"s":<server ms>,"r":<server ms at reply>}
    std::string handleClientMessage(const std::string& msg);

    // Stats for a status page / logs.
    uint64_t callbackCount() const { return m_callbacks; }
    // Callback arrival statistics per source ("media"/"seq"): count, mean/min/max gap (ms).
    std::string cbStatsJson();
    // Last N raw sync callbacks (src, arrival ms, reported seconds) for debugging; JSON array.
    std::string recentCallbacksJson(size_t n = 400);

private:
    struct CbStat { uint64_t n = 0; double firstAt = 0, lastAt = 0, sumGap = 0, minGap = 1e18, maxGap = 0; uint64_t gapsOver100ms = 0; };
    struct CbRec { char src; double at; double seconds; };
    CbStat m_cbMedia, m_cbSeq;
    std::vector<CbRec> m_recent; size_t m_recentHead = 0;
    void syncLocked(const std::string& audioFile, double seconds, const char* src, bool& emit);
    void stopLocked(bool& emit);
    std::string stateJsonLocked(double now);
    void emit(const std::string& json);

    ClockFn m_clock;
    SyncCoreConfig m_cfg;
    BroadcastFn m_broadcast;
    ResolveFn m_resolve;

    mutable std::mutex m_lock;
    uint64_t m_epoch = 0;
    uint64_t m_seq = 0;
    std::string m_file;     // audio file (relative to the music dir)
    std::string m_src;      // "media" | "seq" | ""
    bool m_playing = false;
    double m_anchorPos = 0; // seconds
    double m_anchorAt = 0;  // server ms
    double m_lastCb = 0;    // server ms of last sync callback
    double m_lastMediaCb = -1e18;
    double m_lastSent = -1e18;
    std::string m_seqName;  // last sequence seen
    std::string m_seqAudio; // resolved audio for it
    uint64_t m_callbacks = 0;
    bool m_exact = false, m_exactSeq = false;   // next sync is an estimate: no smoothing (set/cleared under m_lock)
};

std::string jsonEscape(const std::string& s);

} // namespace phonesync
