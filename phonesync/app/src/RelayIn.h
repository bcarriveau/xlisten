#pragma once
/*
 * Server side of the PSYN relay (standalone server / HA add-on).
 *
 *  - FppClock: two-way clock sync with the FPP plugin (ClockPing/ClockPong).  Weighted
 *    least squares over the low-RTT samples gives offset + skew (plugin clock -> server clock)
 *    and an uncertainty; a step (FPP restart, clock jump) is detected like on the phones.
 *  - Timeline: robust line fit (position vs time) over the last few seconds of sync packets
 *    of one playback instance; outliers rejected by MAD, jumps (seek / next song) restart it.
 *  - RelayIn: v1/v2 decoding policy: sequence numbers (loss, reorder, duplicates), boot id
 *    (FPP restart), stale packets, and the choice between
 *       "fpp-clock": timestamps from FPP mapped to server time  (v2 + clock synced)
 *       "arrival":   packet arrival time (v1 plugin, or clock not synced yet)  - the old way
 *    Both timelines are computed for the status page (residual jitter before / after).
 */
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <deque>
#include <mutex>
#include <string>
#include <vector>

#include "Forward.h"
#include "SyncCore.h"

namespace phonesync {

struct LinFit { bool ok = false; double x0 = 0, a = 0, b = 0, rms = 0; int n = 0; };

// y = a + b*(x - x0), weighted least squares; slope=false -> b = 0 (weighted mean)
inline LinFit linFit(const std::vector<double>& x, const std::vector<double>& y, const std::vector<double>& w, bool slope) {
    LinFit f; size_t n = x.size(); if (!n) return f;
    double sw = 0, sx = 0, sy = 0;
    for (size_t i = 0; i < n; ++i) { sw += w[i]; sx += w[i] * x[i]; sy += w[i] * y[i]; }
    if (sw <= 0) return f;
    f.x0 = sx / sw; double my = sy / sw;
    if (slope) {
        double sxx = 0, sxy = 0;
        for (size_t i = 0; i < n; ++i) { double dx = x[i] - f.x0; sxx += w[i] * dx * dx; sxy += w[i] * dx * (y[i] - my); }
        f.b = sxx > 0 ? sxy / sxx : 0;
    }
    f.a = my; f.n = (int)n; f.ok = true;
    double sr = 0; for (size_t i = 0; i < n; ++i) { double r = y[i] - (f.a + f.b * (x[i] - f.x0)); sr += w[i] * r * r; }
    f.rms = std::sqrt(sr / sw);
    return f;
}

class FppClock {
public:
    struct S { double P, off, rtt, at; };   // P: plugin ms, off = plugin - server (ms)
    void reset() { m_s.clear(); m_sus.clear(); m_fit = LinFit(); m_unc = 1e9; m_minRtt = 0; }
    void add(double t1, double t2, double t3, double t4) {
        double rtt = (t4 - t1) - (t3 - t2);
        if (!(rtt >= 0) || rtt > 3000) return;
        S s{ (t2 + t3) / 2, ((t2 - t1) + (t3 - t4)) / 2, rtt, t4 };
        m_pongs++;
        if (m_fit.ok && m_s.size() >= 5) {
            double dev = s.off - offAt(s.P);
            if (std::fabs(dev) > 5 + rtt / 2 + m_minRtt / 2) {   // the round trip cannot explain it
                m_sus.push_back(s); if (m_sus.size() > 8) m_sus.erase(m_sus.begin());
                if (m_sus.size() >= 3) {
                    double lo = 1e18, hi = -1e18, mr = 0;
                    for (size_t i = m_sus.size() - 3; i < m_sus.size(); ++i) { lo = std::min(lo, m_sus[i].off); hi = std::max(hi, m_sus[i].off); mr = std::max(mr, m_sus[i].rtt); }
                    if (hi - lo <= 5 + mr / 2) { m_s.assign(m_sus.end() - 3, m_sus.end()); m_sus.clear(); m_steps++; refit(); }
                }
                return;
            }
        }
        m_sus.clear();
        m_s.push_back(s);
        while (m_s.size() > 240 || (!m_s.empty() && t4 - m_s.front().at > 180000)) m_s.pop_front();
        refit();
    }
    bool synced() const { return m_fit.ok && m_s.size() >= 5 && m_unc < 25; }
    double toServer(double P) const { return P - offAt(P); }
    double offAt(double P) const { return m_fit.a + m_fit.b * (P - m_fit.x0); }
    size_t samples() const { return m_s.size(); }
    std::string json(double nowP) const {
        char b[400];
        snprintf(b, sizeof(b), "{\"synced\":%s,\"samples\":%zu,\"rttMs\":%.2f,\"offsetMs\":%.2f,\"skewPpm\":%.1f,\"uncMs\":%.2f,\"steps\":%llu,\"pongs\":%llu}",
                 synced() ? "true" : "false", m_s.size(), m_minRtt, m_fit.ok ? offAt(nowP) : 0.0, m_fit.b * 1e6, m_unc < 1e8 ? m_unc : -1.0,
                 (unsigned long long)m_steps, (unsigned long long)m_pongs);
        return b;
    }
private:
    void refit() {
        if (m_s.empty()) { m_fit = LinFit(); return; }
        m_minRtt = 1e18; for (auto& s : m_s) m_minRtt = std::min(m_minRtt, s.rtt);
        std::vector<const S*> sel;
        double lim = m_minRtt + std::max(2.0, 0.5 * m_minRtt);
        for (auto& s : m_s) if (s.rtt <= lim) sel.push_back(&s);
        if (sel.size() < 6) {   // too few: the 6 lowest
            std::vector<const S*> all; for (auto& s : m_s) all.push_back(&s);
            std::sort(all.begin(), all.end(), [](const S* a, const S* b) { return a->rtt < b->rtt; });
            sel.assign(all.begin(), all.begin() + std::min<size_t>(6, all.size()));
        }
        std::vector<double> x, y, w;
        double lo = 1e18, hi = -1e18;
        for (auto* s : sel) { x.push_back(s->P); y.push_back(s->off); double d = 1 + (s->rtt - m_minRtt); w.push_back(1 / (d * d)); lo = std::min(lo, s->P); hi = std::max(hi, s->P); }
        bool slope = sel.size() >= 8 && hi - lo > 20000;
        LinFit f = linFit(x, y, w, slope);
        if (slope && std::fabs(f.b) > 500e-6) f = linFit(x, y, w, false);   // implausible skew: offset only
        m_fit = f;
        m_unc = m_minRtt / 2 + f.rms;
    }
    std::deque<S> m_s;
    std::vector<S> m_sus;
    LinFit m_fit;
    double m_unc = 1e9, m_minRtt = 0;
    unsigned long long m_steps = 0, m_pongs = 0;
};

// Smooth show timeline from FPP's position reports.
//
// FPP 9.5 (SDLOut::ProcessData) reports mediaSeconds = (bytes decoded - SDL_GetQueuedAudioSize
// - half a chunk) / byte rate.  SDL's queue only shrinks when the audio device pulls a whole
// buffer (DEFAULT_NUM_SAMPLES = 2048 frames = 46.4 ms at 44.1 kHz), so the reported position is a
// STAIRCASE: constant for 46.4 ms, then +46.4 ms.  That alone is uniform +-23 ms = 13.4 ms rms around
// the true position (Bill's real status: 13.56 ms rms, p95 22.2 ms; measured in a real FPP 9.5.3 fppd:
// steps of exactly 46.44 ms).  Network transit is not involved, and no timestamp can remove it.
// A linear least-squares fit over a long window averages the staircase out: the error of the
// fit's value at "now" is about 2*sigma/sqrt(window/46 ms) = 1 ms at 30 s (3.3 ms at 3 s, the 0.5.0 window).
// The window grows from the song start (slope fixed at 1 below 4 s of data); a jump of > 150 ms
// (seek) restarts it.  Slope is clamped to 0.98..1.02 (an audio clock is within a few hundred ppm).
class Timeline {
public:
    explicit Timeline(double windowMs = 30000) : m_windowMs(windowMs) {}
    void setWindowMs(double w) { m_windowMs = w; }
    void clear() { m_w.clear(); m_recent.clear(); m_fit = LinFit(); m_havePrev = false; }
    // t: server ms the position belongs to; returns the estimated position at `now`.
    double add(double t, double pos, double now, uint32_t inst, const std::string& file) {
        if (file != m_file || inst != m_inst) { clear(); m_file = file; m_inst = inst; }
        else if (m_fit.ok) {
            double r = pos - predict(t);
            // recent-bias detector: the long fit lags a real shift of the timeline by many seconds.  The staircase
            // averages out over 2 s (about 43 independent steps: sigma ~2 ms), so a mean residual of 8+ ms is a real step
            m_recent.push_back({ t, r });
            while (!m_recent.empty() && t - m_recent.front().t > 2000) m_recent.pop_front();
            double span = m_recent.back().t - m_recent.front().t, mean = 0;
            if (span > 1500) { for (auto& q : m_recent) mean += q.r; mean /= m_recent.size(); }
            if (std::fabs(r) > 0.15) clear();                    // seek / restart of the song
            else if (span > 1500 && std::fabs(mean) > 0.008) { std::deque<P> keep; for (auto& q : m_w) if (t - q.t <= 1500) keep.push_back(q); m_w = keep; m_recent.clear(); m_steps++; refit(); m_res.push_back(std::fabs(r) * 1000); }
            else { m_res.push_back(std::fabs(r) * 1000); if (m_res.size() > 1000) m_res.pop_front(); }
        }
        // raw step: how far this report moved relative to the previous one, minus elapsed time (what a phone
        // would see if it followed the raw reports)
        if (m_havePrev) { m_raw.push_back(std::fabs((pos - m_prevPos) - (t - m_prevT) / 1000.0) * 1000); if (m_raw.size() > 1000) m_raw.pop_front(); }
        m_prevPos = pos; m_prevT = t; m_havePrev = true;
        m_w.push_back({ t, pos });
        while (!m_w.empty() && m_w.back().t - m_w.front().t > m_windowMs) m_w.pop_front();
        if (m_windowMs <= 5000 || m_w.size() < 60 || t - m_lastFitT >= 100 || !m_fit.ok) { refit(); m_lastFitT = t; }
        double est = predict(now);
        if (m_haveEst) { m_out.push_back(std::fabs((est - m_estPrev) - (now - m_estPrevAt) / 1000.0) * 1000); if (m_out.size() > 1000) m_out.pop_front(); }
        m_estPrev = est; m_estPrevAt = now; m_haveEst = true;
        return est;
    }
    double predict(double t) const { return m_fit.a + m_fit.b * (t - m_fit.x0) / 1000.0; }
    static std::string statJson(const std::deque<double>& d) {
        std::vector<double> v(d.begin(), d.end());
        double rms = 0; for (double x : v) rms += x * x; rms = v.empty() ? 0 : std::sqrt(rms / v.size());
        std::sort(v.begin(), v.end());
        char b[160]; snprintf(b, sizeof(b), "{\"rms\":%.2f,\"p95\":%.2f,\"n\":%zu}", rms, v.empty() ? 0.0 : v[(size_t)(0.95 * (v.size() - 1))], v.size());
        return b;
    }
    std::string residJson() const { return statJson(m_res); }     // |report - fit| : the source's own jitter
    std::string rawStepJson() const { return statJson(m_raw); }   // |step of consecutive raw reports - elapsed|
    std::string outStepJson() const { return statJson(m_out); }   // same for the position handed to phones
    double windowMs() const { return m_windowMs; }
private:
    struct P { double t, pos; };
    struct R { double t, r; };
    void refit() {
        size_t n = m_w.size();
        std::vector<double> x, y, w(n, 1.0);
        for (auto& p : m_w) { x.push_back(p.t); y.push_back(p.pos); }
        double span = n ? m_w.back().t - m_w.front().t : 0;
        double minSpan = m_windowMs <= 5000 ? 600 : 4000;
        if (n >= 10 && span >= minSpan) {
            LinFit f = linFit(x, y, w, true);
            f.b *= 1000.0;                                     // linFit's slope is per ms; ours per second
            // robust: drop outliers beyond 3 MAD (at least 4 ms), refit once
            std::vector<double> r(n);
            for (size_t i = 0; i < n; ++i) r[i] = std::fabs(y[i] - (f.a + f.b * (x[i] - f.x0) / 1000.0));
            std::vector<double> s = r; std::sort(s.begin(), s.end());
            double lim = std::max(0.004, 3 * 1.4826 * s[n / 2]);
            for (size_t i = 0; i < n; ++i) if (r[i] > lim) w[i] = 0;
            LinFit g = linFit(x, y, w, true); g.b *= 1000.0;
            if (g.ok && g.b > 0.98 && g.b < 1.02) { m_fit = g; return; }
        }
        // few samples / implausible slope: slope 1, intercept = median
        if (!n) { m_fit = LinFit(); return; }
        double x0 = x.back(); std::vector<double> a;
        for (size_t i = 0; i < n; ++i) a.push_back(y[i] - (x[i] - x0) / 1000.0);
        std::sort(a.begin(), a.end());
        m_fit.ok = true; m_fit.x0 = x0; m_fit.b = 1.0; m_fit.a = a[n / 2]; m_fit.n = (int)n;
    }
    std::deque<P> m_w;
    std::deque<R> m_recent;
    unsigned long long m_steps = 0;
    std::deque<double> m_res, m_raw, m_out;
    LinFit m_fit;
    std::string m_file; uint32_t m_inst = 0;
    double m_windowMs = 30000, m_lastFitT = -1e18;
    bool m_havePrev = false, m_haveEst = false;
    double m_prevPos = 0, m_prevT = 0, m_estPrev = 0, m_estPrevAt = 0;
};

class RelayIn {
public:
    explicit RelayIn(SyncCore* core, double timelineWindowMs = 30000) : m_core(core) { for (int i = 0; i < 2; ++i) { m_tlF[i].setWindowMs(timelineWindowMs); m_tlA[i].setWindowMs(3000); } }
    // arrival = server ms (same clock as SyncCore)
    void onPacket(const FwdPacket& p, double arrival) {
        std::lock_guard<std::mutex> l(m_mu);
        if (p.ver == 2) { m_v2++; m_lastV2 = arrival; } else m_v1++;
        if (p.ver == 2) {
            if (p.boot != m_boot) {
                if (m_boot != 0) m_restarts++;
                m_boot = p.boot; m_haveSeq = false; m_clock.reset(); for (int i = 0; i < 2; ++i) { m_tlF[i].clear(); m_tlA[i].clear(); }
            }
            m_source = p.source;
        }
        if (p.kind == FwdKind::ClockPong) { m_clock.add(p.seconds, p.t2, p.sendMs, arrival); return; }
        if (p.kind == FwdKind::ClockPing) return;
        if (p.ver == 2) {
            if (m_haveSeq) {
                if (p.seq == m_lastSeq) { m_dup++; return; }
                if ((int32_t)(p.seq - m_lastSeq) < 0) { m_reorder++; if (m_lost) m_lost--; return; }
                m_lost += p.seq - m_lastSeq - 1;
            }
            m_lastSeq = p.seq; m_haveSeq = true; m_instance = p.instance;
        }
        bool sync = p.kind == FwdKind::MediaSync || p.kind == FwdKind::SeqSync;
        if (!sync) { dispatchEvent(p); return; }
        uint32_t inst = p.ver == 2 ? p.instance : 0;
        int k = p.kind == FwdKind::SeqSync ? 1 : 0;   // media and sequence callbacks are separate timelines
        if (k == 0) m_lastMediaAt = arrival;
        double estA = m_tlA[k].add(arrival, p.seconds, arrival, inst, p.file);   // the old way (stats)
        (void)estA;
        if (p.ver == 2 && m_clock.synced()) {
            double t = m_clock.toServer(p.sendMs);
            if (arrival - t > 2000) { m_stale++; return; }      // older than the fit window: ignore
            double est = m_tlF[k].add(t, p.seconds, arrival, inst, p.file);
            m_mode = "fpp-clock";
            if (p.kind == FwdKind::MediaSync) m_core->mediaSyncEstimated(p.file, est);
            else m_core->seqSyncEstimated(p.file, p.frame, est);
        } else {
            m_mode = "arrival";
            if (p.kind == FwdKind::MediaSync) m_core->mediaSync(p.file, p.seconds);
            else m_core->seqSync(p.file, p.frame, p.seconds);
        }
    }
    // Ping schedule: fast until synced, then every 500 ms; a v1-only plugin never answers -> probe every 5 s.
    double nextPingDelayMs() {
        std::lock_guard<std::mutex> l(m_mu);
        if (m_pings > 20 && m_clock.samples() == 0) return 5000;
        return m_clock.samples() < 20 ? 100 : 500;
    }
    FwdPacket makePing(double now) {
        std::lock_guard<std::mutex> l(m_mu);
        FwdPacket p; p.ver = 2; p.kind = FwdKind::ClockPing; p.seconds = now; p.seq = ++m_pings;
        return p;
    }
    std::string json(double now) {
        std::lock_guard<std::mutex> l(m_mu);
        char b[600];
        int proto = now - m_lastV2 < 3000 ? 2 : (m_v1 ? 1 : 0);
        snprintf(b, sizeof(b), "{\"proto\":%d,\"v1Packets\":%llu,\"v2Packets\":%llu,\"lost\":%llu,\"reordered\":%llu,\"duplicates\":%llu,\"stale\":%llu,"
                 "\"fppRestarts\":%llu,\"boot\":\"%08x\",\"source\":\"%08x\",\"instance\":%u,\"pings\":%llu,",
                 proto, (unsigned long long)m_v1, (unsigned long long)m_v2, (unsigned long long)m_lost, (unsigned long long)m_reorder,
                 (unsigned long long)m_dup, (unsigned long long)m_stale, (unsigned long long)m_restarts, m_boot, m_source, m_instance,
                 (unsigned long long)m_pings);
        int k = now - m_lastMediaAt < 2000 ? 0 : 1;   // report the media stream while there is one
        // plugin "now" for the offset readout: invert approximately
        return std::string(b) + "\"clock\":" + m_clock.json(now + m_clock.offAt(now)) +
               ",\"timeline\":{\"mode\":\"" + m_mode + "\",\"stream\":\"" + (k ? "sequence" : "media") + "\",\"windowMs\":" + std::to_string((int)m_tlF[k].windowMs()) + ",\"residArrivalMs\":" + m_tlA[k].residJson() + ",\"residFppMs\":" + m_tlF[k].residJson() +
               ",\"rawStepMs\":" + m_tlF[k].rawStepJson() + ",\"targetStepMs\":" + m_tlF[k].outStepJson() + "}}";
    }
private:
    void dispatchEvent(const FwdPacket& p) {
        switch (p.kind) {
        case FwdKind::MediaOpen: m_core->mediaOpen(p.file); break;
        case FwdKind::MediaStart: m_core->mediaStart(p.file); break;
        case FwdKind::MediaStop: m_core->mediaStop(p.file); break;
        case FwdKind::SeqOpen: m_core->seqOpen(p.file); break;
        case FwdKind::SeqStart: m_core->seqStart(p.file); break;
        case FwdKind::SeqStop: m_core->seqStop(p.file); break;
        default: break;
        }
    }
    SyncCore* m_core;
    std::mutex m_mu;
    FppClock m_clock;
    Timeline m_tlA[2], m_tlF[2];   // [0] media callbacks, [1] sequence callbacks
    double m_lastMediaAt = -1e9;
    std::string m_mode = "arrival";
    unsigned long long m_v1 = 0, m_v2 = 0, m_lost = 0, m_reorder = 0, m_dup = 0, m_stale = 0, m_restarts = 0, m_pings = 0;
    uint32_t m_boot = 0, m_source = 0, m_lastSeq = 0, m_instance = 0;
    bool m_haveSeq = false;
    double m_lastV2 = -1e18;
};

} // namespace phonesync
