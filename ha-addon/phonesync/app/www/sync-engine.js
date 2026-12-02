/*
 * fpp-phone-sync: browser sync engine (also loaded by the Node headless test).
 *
 * Model
 *   The plugin sends a timeline anchor: file F was at `pos` s at server time
 *   `at` ms (server = fppd's monotonic clock).  We estimate
 *   offset = serverClock - localClock with NTP-style ping/pong (min-RTT
 *   filter), then every tick:
 *       target  = pos + (now + offset - at)/1000 + userOffset
 *       err     = audio.currentTime - target          (+ = we are ahead)
 *   |err| > hardSeekSec  -> seek (with a learned seek-latency lead)
 *   |err| > enter        -> playbackRate = 1 - err/correctionHorizon (clamped)
 *   |err| < exit         -> playbackRate = 1
 *
 * No dependencies.  Exposes globalThis.PhoneSync (browser) / module.exports (Node).
 */
(function (root) {
  "use strict";

  const DEFAULTS = {
    tickMs: 200,
    hardSeekSec: 0.12,       // above this, seek instead of rate-nudging
    seekCooldownMs: 1500,
    rateEnterSec: 0.008,     // start nudging above 8 ms
    rateExitSec: 0.003,      // stop nudging below 3 ms (hysteresis)
    correctionHorizonSec: 1.5, // aim to remove the error over ~1.5 s
    maxRateDelta: 0.02,      // small errors: playbackRate within 0.98..1.02 (inaudible with preservesPitch)
    maxRateDeltaBig: 0.05,   // errors > bigErrSec (typically right after a seek): up to 5 %
    bigErrSec: 0.04,
    maxDriftComp: 0.01,      // learned clock-drift compensation limit (+-1 %). Real audio clocks differ by <0.05 %, but a software-paced master can be off by 0.5 %.
    staleMs: 1200,           // connected but no MultiSync callback for this long -> show paused/stopped
    disconnectGraceMs: 15000,// disconnected: keep free-running on the last anchor this long
    pingFastMs: 250,         // first pings, to converge quickly
    pingSlowMs: 2000,
    pingWindow: 12,          // keep this many samples; use the min-RTT one
    errWindow: 5,            // median filter over audio position error
    reconnectMinMs: 500,
    reconnectMaxMs: 5000,
  };

  function median(a) {
    if (!a.length) return 0;
    const s = a.slice().sort((x, y) => x - y);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function encodePath(p) {
    return p.split("/").map(encodeURIComponent).join("/");
  }

  class ClockSync {
    constructor(windowSize) {
      this.samples = [];
      this.windowSize = windowSize;
      this.offset = null; // server - local (ms)
      this.rtt = null;
    }
    add(c0, s, r, c1) {
      const rtt = (c1 - c0) - (r - s);
      const off = ((s - c0) + (r - c1)) / 2;
      if (rtt < 0 || !isFinite(off)) return;
      this.samples.push({ rtt, off, t: c1 });
      if (this.samples.length > this.windowSize) this.samples.shift();
      let best = this.samples[0];
      for (const x of this.samples) if (x.rtt < best.rtt) best = x;
      this.offset = best.off;
      this.rtt = best.rtt;
    }
    reset() { this.samples = []; this.offset = null; this.rtt = null; }
  }

  class PhoneSyncClient {
    constructor(opts) {
      this.o = Object.assign({}, DEFAULTS, opts.tuning || {});
      this.wsUrl = opts.wsUrl;
      this.audio = opts.audio;
      this.audioBase = opts.audioBase || "audio/";
      this.now = opts.now || (() => performance.now());
      this.WS = opts.WebSocketImpl || root.WebSocket;
      this.log = opts.log || (() => {});
      this.onStatus = opts.onStatus || (() => {});
      this.clientName = opts.clientName || "";
      this.userOffsetSec = (opts.userOffsetMs || 0) / 1000;
      this.globalOffsetSec = 0; // from the plugin's settings (hello.globalOffsetMs)
      this.clock = new ClockSync(this.o.pingWindow);
      this.state = null;        // last "state" message
      this.loadedFile = null;
      this.errs = [];
      this.nudging = false;
      this.lastSeekAt = -1e9;
      this.seekLeadSec = 0.08;  // learned: how far ahead to aim a seek while playing (pipeline already running)
      this.startLeadSec = 0.12; // learned: same, for a start from paused (decoder/pipeline spin-up is much slower)
      this.seekKind = "seek";
      this.driftComp = 0;       // learned: playbackRate offset that cancels clock drift
      this.pendingSeekCheck = null;
      this.pingId = 0;
      this.pingsSent = 0;
      this.pending = new Map();
      this.ws = null;
      this.reconnectMs = this.o.reconnectMinMs;
      this.running = false;
      this.lastErr = null;
      this.stats = { seeks: 0, reconnects: 0, rate: 1 };
      this.seekLog = [];        // [now, target, reason, median err before] (debug/measurement)
    }

    start() {
      if (this.running) return;
      this.running = true;
      this._connect();
      this._tickTimer = setInterval(() => this._tick(), this.o.tickMs);
      this._telTimer = setInterval(() => this._maybeTel(), 1000);
    }
    stop() {
      this.running = false;
      clearInterval(this._tickTimer);
      clearInterval(this._telTimer);
      clearTimeout(this._pingTimer);
      clearTimeout(this._reconnectTimer);
      if (this.ws) try { this.ws.close(); } catch (e) {}
      try { this.audio.pause(); } catch (e) {}
    }
    setUserOffsetMs(ms) { this.userOffsetSec = ms / 1000; this.errs = []; }
    // (drift compensation survives seeks and track changes: it is a property of the phone)
    // Call on visibilitychange->visible / network change: resync fast.
    kick() { this.lastSeekAt = -1e9; this.errs = []; this.pingsSent = 0; this._schedulePing(0); }

    // ---- connection -------------------------------------------------------
    _connect() {
      if (!this.running) return;
      let ws;
      try { ws = new this.WS(this.wsUrl); } catch (e) { return this._scheduleReconnect(); }
      this.ws = ws;
      ws.onopen = () => {
        this.log("ws open");
        this.reconnectMs = this.o.reconnectMinMs;
        // keep old clock samples: the offset barely drifts during a short drop,
        // and resetting would pause audio until the first pong
        this.pingsSent = 0;
        this._schedulePing(0);
      };
      ws.onmessage = (ev) => this._onMessage(typeof ev.data === "string" ? ev.data : String(ev.data));
      ws.onclose = () => {
        this.log("ws closed");
        if (this.ws === ws) { this.ws = null; this._scheduleReconnect(); }
      };
      ws.onerror = () => {};
    }
    _scheduleReconnect() {
      if (!this.running) return;
      clearTimeout(this._pingTimer);
      this.stats.reconnects++;
      this._reconnectTimer = setTimeout(() => this._connect(), this.reconnectMs);
      this.reconnectMs = Math.min(this.o.reconnectMaxMs, this.reconnectMs * 2);
    }
    _schedulePing(delay) {
      clearTimeout(this._pingTimer);
      this._pingTimer = setTimeout(() => this._ping(), delay);
    }
    _ping() {
      if (!this.ws || this.ws.readyState !== 1) return;
      const id = ++this.pingId;
      const c = this.now();
      this.pending.set(id, c);
      if (this.pending.size > 20) this.pending.delete(this.pending.keys().next().value);
      try { this.ws.send(JSON.stringify({ t: "ping", id, c })); } catch (e) {}
      this.pingsSent++;
      this._schedulePing(this.pingsSent < 10 ? this.o.pingFastMs : this.o.pingSlowMs);
    }
    _onMessage(txt) {
      let m;
      try { m = JSON.parse(txt); } catch (e) { return; }
      if (m.t === "pong") {
        const c0 = this.pending.get(m.id);
        if (c0 === undefined) return;
        this.pending.delete(m.id);
        this.clock.add(c0, m.s, m.r, this.now());
      } else if (m.t === "state") {
        if (this.state && m.epoch !== this.state.epoch) this.errs = [];
        this.state = m;
      } else if (m.t === "prepare" && m.file) {
        this._prefetch(m.file);
      } else if (m.t === "hello") {
        if (m.audioBase && !this.o.forceAudioBase) this.audioBase = m.audioBase;
        this.globalOffsetSec = (m.globalOffsetMs || 0) / 1000;
      }
    }

    _maybeTel() {
      if (!this.ws || this.ws.readyState !== 1) return;
      try {
        this.ws.send(JSON.stringify({ t: "tel", err: this.lastErr, rate: this.audio && this.audio.playbackRate,
          file: this.loadedFile || "", name: this.clientName || "" }));
      } catch (e) {}
    }

    // fppd announced the next file (MultiSync "open"): pull it into the HTTP cache now so the
    // <audio> element can start it from cache at the track change instead of after a download.
    _prefetch(file) {
      if (this.prefetched && this.prefetched.has(file)) return;
      (this.prefetched = this.prefetched || new Set()).add(file);
      this.stats.prefetches = (this.stats.prefetches || 0) + 1;
      try {
        const f = root.fetch;
        if (f) f(this.audioBase + encodePath(file), { cache: "force-cache" }).then((r) => r.arrayBuffer()).catch(() => this.prefetched.delete(file));
      } catch (e) {}
    }

    // ---- control loop -----------------------------------------------------
    serverNow() { return this.clock.offset === null ? null : this.now() + this.clock.offset; }

    // Where the show is right now (s), or null if nothing should be playing.
    showPosition() {
      const st = this.state, sn = this.serverNow();
      if (!st || sn === null || !st.playing || !st.file) return null;
      const connected = !!(this.ws && this.ws.readyState === 1);
      // Connected + no heartbeat = the show paused or the master went away.
      // Disconnected = probably our Wi-Fi blipped: keep free-running a while.
      if (sn - st.cb > (connected ? this.o.staleMs : this.o.disconnectGraceMs)) return null;
      return st.pos + (sn - st.at) / 1000;
    }

    _setRate(r) {
      if (Math.abs(this.audio.playbackRate - r) > 0.0001) {
        this.audio.playbackRate = r;
        this.stats.rate = r;
      }
    }

    _seek(target, now, reason, errBefore) {
      this.seekLog.push([now, target, reason || "?", errBefore == null ? null : errBefore]);
      if (this.seekLog.length > 200) this.seekLog.shift();
      this.seekKind = reason === "start" ? "start" : "seek";
      this.audio.currentTime = Math.max(0, target + (this.seekKind === "start" ? this.startLeadSec : this.seekLeadSec));
      this.lastSeekAt = now;
      this.errs = [];
      this.nudging = false;
      this._setRate(1 + this.driftComp);
      this.stats.seeks++;
      this.pendingSeekCheck = now + 700; // measure residual to learn seek latency
      this.seekResiduals = [];
    }

    _tick() {
      const now = this.now();
      const pos = this.showPosition();
      const st = this.state;
      const a = this.audio;

      if (pos === null) {
        if (!a.paused) a.pause();
        this.prebuffered = false;
        this._status("idle", null);
        return;
      }
      if (st.file !== this.loadedFile) {
        this.loadedFile = st.file;
        this.prebuffered = false;
        a.src = this.audioBase + encodePath(st.file);
        try { a.load && a.load(); } catch (e) {}
        this.errs = [];
        this.lastSeekAt = -1e9;
        this._status("loading", null);
        return;
      }
      if (a.readyState < 1) { this._status("loading", null); return; } // no metadata yet
      const target = pos + this.userOffsetSec + this.globalOffsetSec;
      if (a.duration && isFinite(a.duration) && target > a.duration + 0.5) {
        if (!a.paused) a.pause();
        this._status("ended", null);
        return;
      }
      if (a.paused) {
        this._seek(target, now, "start");
        const p = a.play();
        if (p && p.catch) p.catch((e) => this._status("blocked", null, String(e)));
        return;
      }
      if (a.seeking) return;

      const err = a.currentTime - target;
      this.errs.push(err);
      if (this.errs.length > this.o.errWindow) this.errs.shift();
      const e = median(this.errs);
      this.lastErr = e;

      if (this.pendingSeekCheck !== null && now >= this.pendingSeekCheck) {
        this.seekResiduals.push(err);
        if (this.seekResiduals.length >= 3) {
          // residual < 0 => we landed behind => aim further ahead next time
          // Gain 0.5, step limited to +-150 ms: the first seek after a cold load is an outlier
          // (decoder spin-up) and used to over-correct the next one by +230 ms.
          const step = Math.max(-0.15, Math.min(0.15, 0.5 * median(this.seekResiduals)));
          if (this.seekKind === "start") this.startLeadSec = Math.min(1.0, Math.max(0, this.startLeadSec - step));
          else this.seekLeadSec = Math.min(1.0, Math.max(0, this.seekLeadSec - step));
          this.pendingSeekCheck = null;
        }
      }

      if (Math.abs(e) > this.o.hardSeekSec && this.errs.length >= 3) {
        if (now - this.lastSeekAt > this.o.seekCooldownMs) this._seek(target, now, "err", e);
      } else if (this.errs.length >= this.o.errWindow) {
        // Decide only on a full window of samples taken at the current rate,
        // then start a fresh window: deciding on samples from before the last
        // rate change makes the loop overshoot and oscillate.
        const outside = this.nudging ? Math.abs(e) > this.o.rateExitSec : Math.abs(e) > this.o.rateEnterSec;
        let d = 0;
        if (outside) {
          this.nudging = true;
          const lim = Math.abs(e) > this.o.bigErrSec ? this.o.maxRateDeltaBig : this.o.maxRateDelta;
          d = Math.max(-lim, Math.min(lim, -e / this.o.correctionHorizonSec));
          // slow integrator: learns this device's clock drift vs the show.
          // Only from small errors -- seek residuals would wind it up.
          if (Math.abs(e) < this.o.bigErrSec)
            this.driftComp = Math.max(this.o.maxDriftComp * -1, Math.min(this.o.maxDriftComp, this.driftComp + 0.05 * d));
        } else {
          this.nudging = false;
        }
        this._setRate(1 + this.driftComp + d);
        this.errs = [];
      }
      this._status("playing", e);
    }

    _status(mode, err, detail) {
      this.onStatus({
        mode, err, detail,
        file: this.state && this.state.file,
        offsetMs: this.clock.offset, rttMs: this.clock.rtt,
        rate: this.audio.playbackRate, seekLeadMs: this.seekLeadSec * 1000, startLeadMs: this.startLeadSec * 1000, driftPpm: this.driftComp * 1e6,
        seeks: this.stats.seeks, reconnects: this.stats.reconnects,
        connected: !!(this.ws && this.ws.readyState === 1),
      });
    }
  }

  const api = { PhoneSyncClient, ClockSync, DEFAULTS, median, encodePath };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PhoneSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
