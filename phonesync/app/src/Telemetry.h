#pragma once
// Last-known sync error from each connected phone ({"t":"tel", ...} over the WebSocket).
#include <cmath>
#include <map>
#include <initializer_list>
#include <mutex>
#include <cstdlib>
#include <sstream>
#include <string>

namespace phonesync {

class Telemetry {
public:
    bool maybe(int id, const std::string& msg) {
        if (msg.find("\"tel\"") == std::string::npos) return false;
        Phone p;
        p.err = nan("");
        p.rate = 1;
        findNumber(msg, "err", p.err);
        findNumber(msg, "rate", p.rate);
        p.file = findString(msg, "file");
        p.name = findString(msg, "name");
        // per-device diagnostics (optional; older players do not send them)
        for (const char* k : {"ua", "path", "playMode", "controlProfile", "clock", "rh", "route", "ctxState", "vis", "plat", "audioSession", "wdWhy", "calMode", "calEngine", "calSrc", "calLevel", "calRoute", "calRecorder", "calConf", "calHeld", "calSettings"}) p.str[k] = findString(msg, k).substr(0, 200);
        for (const char* k : {"outLatMs", "baseLatMs", "audLatMs", "driftPpm", "seeks", "streamExtraMs", "stalls", "resumes", "resyncs", "rateChanges", "rateHiccups", "rateUnsafe", "reanchors", "clockSteps", "driftResets", "rateRetries", "ctxJumps", "latSteps", "upS", "wdSuppressed", "wdBudgetLeft", "wdBackoffS", "clkUncMs", "clkSkewPpm", "wakes", "worker", "calRawMs", "calClaimMs", "calResidualMs", "calInMs", "calAppliedMs", "calRouteDeltaMs", "calSpreadMs", "calGaps", "calOverlaps"}) {
            double v = nan(""); findNumber(msg, k, v); p.num[k] = v;
        }
        p.pp = msg.find("\"pp\":true") != std::string::npos ? 1 : msg.find("\"pp\":false") != std::string::npos ? 0 : -1;
        if (p.name.empty()) p.name = "phone-" + std::to_string(id);
        std::lock_guard<std::mutex> l(m_mu);
        m_phones[id] = std::move(p);
        return true;
    }
    void drop(int id) {
        std::lock_guard<std::mutex> l(m_mu);
        m_phones.erase(id);
    }
    std::string json() const {
        std::lock_guard<std::mutex> l(m_mu);
        std::ostringstream o;
        o << "[";
        bool first = true;
        for (auto& kv : m_phones) {
            if (!first) o << ",";
            first = false;
            const Phone& p = kv.second;
            o << "{\"id\":" << kv.first << ",\"name\":" << quote(p.name)
              << ",\"file\":" << quote(p.file) << ",\"rate\":" << p.rate;
            if (!std::isnan(p.err)) o << ",\"errMs\":" << (p.err * 1000.0);
            else o << ",\"errMs\":null";
            for (auto& sv : p.str) if (!sv.second.empty()) o << ",\"" << sv.first << "\":" << quote(sv.second);
            for (auto& nv : p.num) if (!std::isnan(nv.second)) o << ",\"" << nv.first << "\":" << nv.second;
            if (p.pp >= 0) o << ",\"pp\":" << (p.pp ? "true" : "false");
            o << "}";
        }
        o << "]";
        return o.str();
    }
private:
    struct Phone { std::string name, file; double err, rate; int pp = -1; std::map<std::string, std::string> str; std::map<std::string, double> num; };
    static void findNumber(const std::string& j, const char* k, double& out) {
        std::string pat = std::string("\"") + k + "\":";
        size_t i = j.find(pat);
        if (i == std::string::npos) return;
        const char* v = j.c_str() + i + pat.size();
        if (*v != '-' && (*v < '0' || *v > '9')) return; // null / not a number
        out = std::atof(v);
    }
    static std::string findString(const std::string& j, const char* k) {
        std::string pat = std::string("\"") + k + "\":\"";
        size_t i = j.find(pat);
        if (i == std::string::npos) return "";
        i += pat.size();
        std::string s;
        for (; i < j.size() && j[i] != '"'; ++i) {
            if (j[i] == '\\' && i + 1 < j.size()) { s += j[++i]; continue; }
            s += j[i];
        }
        return s;
    }
    static std::string quote(const std::string& s) {
        std::string o = "\"";
        for (char c : s) {
            if (c == '"' || c == '\\') o += '\\';
            if ((unsigned char)c < 32) continue;
            o += c;
        }
        return o + "\"";
    }
    mutable std::mutex m_mu;
    std::map<int, Phone> m_phones;
};

} // namespace phonesync
