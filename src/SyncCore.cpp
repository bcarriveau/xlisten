#include "SyncCore.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace phonesync {

std::string jsonEscape(const std::string& s) {
    std::string o;
    o.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
        case '"': o += "\\\""; break;
        case '\\': o += "\\\\"; break;
        case '\n': o += "\\n"; break;
        case '\r': o += "\\r"; break;
        case '\t': o += "\\t"; break;
        default:
            if (c < 0x20) {
                char b[8];
                snprintf(b, sizeof(b), "\\u%04x", c);
                o += b;
            } else {
                o += (char)c;
            }
        }
    }
    return o;
}

SyncCore::SyncCore(ClockFn clock, SyncCoreConfig cfg) :
    m_clock(std::move(clock)), m_cfg(cfg) {}

void SyncCore::setBroadcast(BroadcastFn fn) {
    std::lock_guard<std::mutex> l(m_lock);
    m_broadcast = std::move(fn);
}
void SyncCore::setSequenceAudioResolver(ResolveFn fn) {
    std::lock_guard<std::mutex> l(m_lock);
    m_resolve = std::move(fn);
}

void SyncCore::emit(const std::string& json) {
    BroadcastFn b;
    {
        std::lock_guard<std::mutex> l(m_lock);
        b = m_broadcast;
    }
    if (b && !json.empty())
        b(json);
}

std::string SyncCore::stateJsonLocked(double now) {
    char num[256];
    std::string j = "{\"t\":\"state\",\"seq\":";
    j += std::to_string(++m_seq);
    j += ",\"epoch\":" + std::to_string(m_epoch);
    j += ",\"file\":\"" + jsonEscape(m_file) + "\"";
    j += ",\"src\":\"" + m_src + "\"";
    j += std::string(",\"playing\":") + (m_playing ? "true" : "false");
    snprintf(num, sizeof(num), ",\"pos\":%.4f,\"at\":%.3f,\"cb\":%.3f,\"s\":%.3f,\"rate\":1",
             m_anchorPos, m_anchorAt, m_lastCb, now);
    j += num;
    j += "}";
    return j;
}

std::string SyncCore::snapshotJson() {
    std::lock_guard<std::mutex> l(m_lock);
    return stateJsonLocked(m_clock());
}

std::string SyncCore::helloJson(const std::string& audioBase, const std::string& version, int globalOffsetMs) {
    std::lock_guard<std::mutex> l(m_lock);
    char num[64];
    snprintf(num, sizeof(num), "%.3f", m_clock());
    return std::string("{\"t\":\"hello\",\"proto\":1,\"version\":\"") + jsonEscape(version) +
           "\",\"audioBase\":\"" + jsonEscape(audioBase) + "\",\"globalOffsetMs\":" + std::to_string(globalOffsetMs) + ",\"s\":" + num + "}";
}

void SyncCore::syncLocked(const std::string& audioFile, double seconds, const char* src, bool& emitNow) {
    double now = m_clock();
    m_callbacks++;
    if (!std::isfinite(seconds) || seconds < 0)
        seconds = 0;
    bool hard = false;
    if (!m_playing || audioFile != m_file) {
        hard = true;
    } else {
        double predicted = m_anchorPos + (now - m_anchorAt) / 1000.0;
        double err = seconds - predicted;
        if (std::fabs(err) > m_cfg.jumpThresholdSec) {
            hard = true;
        } else {
            m_anchorPos = predicted + m_cfg.smoothingAlpha * err;
            m_anchorAt = now;
        }
    }
    if (hard) {
        m_epoch++;
        m_file = audioFile;
        m_anchorPos = seconds;
        m_anchorAt = now;
        m_playing = true;
        emitNow = true;
    }
    m_src = src;
    m_lastCb = now;
    if (now - m_lastSent >= m_cfg.heartbeatMs)
        emitNow = true;
}

void SyncCore::stopLocked(bool& emitNow) {
    if (m_playing) {
        double now = m_clock();
        m_anchorPos = m_anchorPos + (now - m_anchorAt) / 1000.0;
        m_anchorAt = now;
        m_playing = false;
        m_epoch++;
        emitNow = true;
    }
}

void SyncCore::mediaOpen(const std::string& file) {
    // Nothing to play yet; phones could prefetch.  Announce it.
    std::string out;
    {
        std::lock_guard<std::mutex> l(m_lock);
        char num[64];
        snprintf(num, sizeof(num), "%.3f", m_clock());
        out = "{\"t\":\"prepare\",\"file\":\"" + jsonEscape(file) + "\",\"s\":" + num + "}";
    }
    emit(out);
}

void SyncCore::mediaStart(const std::string& file) {
    // Don't anchor here: on a remote the Start callback carries no position
    // (a mid-song start would anchor at 0 for up to 0.5 s).  The first
    // mediaSync() right after it anchors the timeline.
    std::lock_guard<std::mutex> l(m_lock);
    m_lastMediaCb = m_clock();
    (void)file;
}

void SyncCore::mediaSync(const std::string& file, double seconds) {
    bool e = false;
    std::string out;
    {
        std::lock_guard<std::mutex> l(m_lock);
        m_lastMediaCb = m_clock();
        syncLocked(file, seconds, "media", e);
        if (e) { out = stateJsonLocked(m_clock()); m_lastSent = m_clock(); }
    }
    emit(out);
}

void SyncCore::mediaStop(const std::string& file) {
    bool e = false;
    std::string out;
    {
        std::lock_guard<std::mutex> l(m_lock);
        if (file.empty() || file == m_file)
            stopLocked(e);
        if (e) { out = stateJsonLocked(m_clock()); m_lastSent = m_clock(); }
    }
    emit(out);
}

void SyncCore::seqOpen(const std::string& file) {
    std::lock_guard<std::mutex> l(m_lock);
    m_seqName = file;
    m_seqAudio = m_resolve ? m_resolve(file) : "";
}
void SyncCore::seqStart(const std::string& file) { seqOpen(file); }

void SyncCore::seqSync(const std::string& file, int frame, double seconds) {
    // seconds = frame / refreshRate is the START of the frame being output;
    // on average the show is half a frame further along.
    if (frame > 0 && seconds > 0)
        seconds += 0.5 * seconds / frame;
    bool e = false;
    std::string out;
    {
        std::lock_guard<std::mutex> l(m_lock);
        double now = m_clock();
        if (now - m_lastMediaCb < m_cfg.mediaPreferenceMs)
            return; // media is driving
        if (file != m_seqName) {
            m_seqName = file;
            m_seqAudio = m_resolve ? m_resolve(file) : "";
        }
        if (m_seqAudio.empty())
            return;
        syncLocked(m_seqAudio, seconds, "seq", e);
        if (e) { out = stateJsonLocked(m_clock()); m_lastSent = m_clock(); }
    }
    emit(out);
}

void SyncCore::seqStop(const std::string& file) {
    bool e = false;
    std::string out;
    {
        std::lock_guard<std::mutex> l(m_lock);
        if (m_src == "seq" && file == m_seqName)
            stopLocked(e);
        if (e) { out = stateJsonLocked(m_clock()); m_lastSent = m_clock(); }
    }
    emit(out);
}

void SyncCore::blank() {}

// Tiny field extraction; client messages are small and come from our own page.
static bool findNumber(const std::string& m, const char* key, double& out) {
    std::string k = std::string("\"") + key + "\"";
    size_t p = m.find(k);
    if (p == std::string::npos) return false;
    p = m.find(':', p + k.size());
    if (p == std::string::npos) return false;
    const char* s = m.c_str() + p + 1;
    char* end = nullptr;
    out = strtod(s, &end);
    return end != s;
}

std::string SyncCore::handleClientMessage(const std::string& msg) {
    double recv = m_clock();
    if (msg.size() > 512)
        return "";
    if (msg.find("\"ping\"") != std::string::npos) {
        double id = 0, c = 0;
        findNumber(msg, "id", id);
        findNumber(msg, "c", c);
        char buf[200];
        snprintf(buf, sizeof(buf), "{\"t\":\"pong\",\"id\":%.0f,\"c\":%.3f,\"s\":%.3f,\"r\":%.3f}",
                 id, c, recv, m_clock());
        return buf;
    }
    if (msg.find("\"state?\"") != std::string::npos)
        return snapshotJson();
    return "";
}

} // namespace phonesync
