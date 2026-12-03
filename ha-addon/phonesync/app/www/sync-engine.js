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
 *   |err| < exit         -> playbackRate = 1 + learned drift
 *
 * Rates: the player pages set preservesPitch = false.  In Chromium a
 * pitch-preserving element ignores rates within ~0.1 % of 1 (passthrough) and
 * stretches larger ones with WSOLA, which consumes audio non-linearly; the
 * engine's small corrections then flip between the two, and what you hear
 * wanders away from currentTime.  Plain resampling is linear and exact, and the
 * pitch shift of a <1 % nudge is inaudible.  See docs/12-android-chrome-drift.md.
 * The `audio` object may also be a WebAudioPlayer (webaudio-player.js).
 *
 * No dependencies.  Exposes globalThis.PhoneSync (browser) / module.exports (Node).
 */
(function (root) {
  "use strict";

  const DEFAULTS = {
    tickMs: 200,
    hardSeekSec: 0.12,       // above this, seek instead of rate-nudging
    seekCooldownMs: 1500,
    rateEnterSec: 0.004,     // start nudging above 4 ms
    rateExitSec: 0.001,      // stop nudging below 1 ms (hysteresis)
    correctionHorizonSec: 1.5, // aim to remove the error over ~1.5 s
    maxRateDelta: 0.008,     // small errors: playbackRate within 0.992..1.008 (<14 cents of pitch while correcting)
    maxRateDeltaBig: 0.025,  // errors > bigErrSec (after a seek or Wi-Fi gap): up to 2.5 %, briefly
    hiccupJumpSec: 0.045,    // a rate change followed (within 2.5 s) by a position jump this big = this device stalls on rate changes
    unsafeSeekSec: 0.04,     // ...then: never touch the rate again, correct with seeks above this
    minRateIntervalMs: 0,    // iOS: every playbackRate change can cost a 80-300 ms audio hiccup (WebKit bug 163433) -> rare changes
    rateQuantum: 0.0001,     // ignore rate changes smaller than this
    maxRateStep: 0.02,       // slew limit: rate changes by at most this much per decision (no lurching)
    bigErrSec: 0.015,
    maxRateDeltaHuge: 0.05,  // errors > hugeErrSec (a seek landed off, slow phones): up to 5 %, for a second or two
    hugeErrSec: 0.04,
    driftLearnMaxErrSec: 0.015, // the drift integrator learns only from errors below this...
    driftLearnAfterSeekMs: 4000, // ...and not right after a seek (the residual is not drift)
    driftGain: 0.02,         // integrator gain per decision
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
      this.rateHist = [];       // last rate decisions (diagnostics)
      if (this.audio && this.audio.exactSeek) { this.seekLeadSec = 0; this.startLeadSec = 0; }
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
    kick() { this.resync(); this.pingsSent = 0; this._schedulePing(0); }
    // After anything that may have moved our audio relative to the show (resume after the
    // screen was off, an audio-focus loss, a context interruption): drop old measurements
    // and fix the position with ONE seek on the next measurement, not a long rate slew.
    resync() {
      this.lastSeekAt = -1e9; this.errs = []; this.nudging = false; this.resyncPending = true;
      this.stats.resyncs = (this.stats.resyncs || 0) + 1;
    }
    // Swap the audio backend at run time (Web Audio -> <audio> element fallback).
    setAudio(a) {
      try { this.audio.pause(); } catch (e) {}
      this.audio = a; this.loadedFile = null; this.errs = []; this.lastSeekAt = -1e9; this.nudging = false;
      this.pendingSeekCheck = null; this.wasStalled = false;
      if (a.exactSeek) { this.seekLeadSec = 0; this.startLeadSec = 0; } else { this.seekLeadSec = 0.08; this.startLeadSec = 0.12; }
    }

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
        this.ws.send(JSON.stringify(Object.assign({ t: "tel", err: this.lastErr, rate: this.audio && this.audio.playbackRate,
          file: this.loadedFile || "", name: this.clientName || "" }, this.diagnostics())));
      } catch (e) {}
    }

    // What the status page shows per phone, so a drifting device can be diagnosed remotely.
    diagnostics() {
      const a = this.audio || {}, r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
      const nav = root.navigator;
      return {
        ua: nav && nav.userAgent ? String(nav.userAgent).slice(0, 160) : "",
        path: a.engineName || "element",
        clock: a.clockPath || "currentTime",
        pp: a.preservesPitch === undefined ? null : !!a.preservesPitch,
        outLatMs: a.outputLatency == null ? null : r3(a.outputLatency * 1000),
        baseLatMs: a.baseLatency == null ? null : r3(a.baseLatency * 1000),
        audLatMs: a.audibleLatency == null ? null : r3(a.audibleLatency * 1000),
        driftPpm: Math.round(this.driftComp * 1e6),
        seeks: this.stats.seeks,
        resyncs: this.stats.resyncs || 0,
        rateChanges: this.stats.rateChanges || 0,
        rateUnsafe: this.rateUnsafe ? 1 : 0,
        audioSession: root.navigator && root.navigator.audioSession ? String(root.navigator.audioSession.type) : "",
        rateHiccups: this.stats.rateHiccups || 0,
        plat: this.o.platform || "",
        vis: root.document && root.document.visibilityState || "",
        ...(a.diag ? a.diag() : {}),
        rh: this.rateHist.map((x) => x.toFixed(4)).join(" "),
      };
    }

    // fppd announced the next file (MultiSync "open"): pull it into the HTTP cache now so the
    // <audio> element can start it from cache at the track change instead of after a download.
    _prefetch(file) {
      if (this.prefetched && this.prefetched.has(file)) return;
      (this.prefetched = this.prefetched || new Set()).add(file);
      this.stats.prefetches = (this.stats.prefetches || 0) + 1;
      if (this.audio && typeof this.audio.prefetch === "function") { // WebAudioPlayer: fetch + decode ahead
        try { this.audio.prefetch(this.audioBase + encodePath(file)); } catch (e) {}
        return;
      }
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

    _setRate(r, force) {
      if (this.rateUnsafe) { if (force && Math.abs(this.audio.playbackRate - 1) > 0.0001) { this.audio.playbackRate = 1; this.stats.rate = 1; } return; }
      if (Math.abs(this.audio.playbackRate - r) <= this.o.rateQuantum) return;
      const t = this.now();
      // Rare-change mode (iOS): at most one rate change per minRateIntervalMs, except returning to ~1.0 after a seek.
      if (!force && this.o.minRateIntervalMs && t - (this.lastRateAt || -1e9) < this.o.minRateIntervalMs) return;
      this.lastRateAt = t;
      const old = this.audio.playbackRate;
      // err0 = the last raw sample before the change; err moves by (rate - 1) per second
      this.rateWatch = !force && this.lastRaw ? { at: t, ct0: this.lastRaw.ct, t0: this.lastRaw.t, old, nw: r, hits: 0 } : null;
      this.audio.playbackRate = r;
      this.stats.rate = r;
      this.stats.rateChanges = (this.stats.rateChanges || 0) + 1;
    }

    _seek(target, now, reason, errBefore) {
      this.seekLog.push([now, target, reason || "?", errBefore == null ? null : errBefore]);
      if (this.seekLog.length > 200) this.seekLog.shift();
      this.seekKind = reason === "start" ? "start" : "seek";
      const lead = this.audio.exactSeek ? 0 : (this.seekKind === "start" ? this.startLeadSec : this.seekLeadSec);
      this.audio.currentTime = Math.max(0, target + lead);
      this.lastSeekAt = now;
      this.errs = [];
      this.nudging = false;
      this.rateWatch = null;
      this._setRate(1 + this.driftComp, true);
      this.stats.seeks++;
      this.pendingSeekCheck = now + 700; // measure residual to learn seek latency
      this.seekResiduals = [];
    }

    _tick() {
      const now = this.now();
      const pos = this.showPosition();
      const st = this.state;
      const a = this.audio;

      // Web Audio player: the browser suspended/interrupted the context (screen off, call, focus loss).
      if (a.stalled) {
        this.wasStalled = true;
        if (a.recover) a.recover();
        this._status("suspended", null);
        return;
      }
      if (this.wasStalled) { this.wasStalled = false; this.resync(); }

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
      if (this.rateWatch) {   // did the last rate change stall the audio?
        const w = this.rateWatch, dt = (now - w.at) / 1000;
        if (dt > 2.5) this.rateWatch = null;
        else if (dt > 0.15) {
          // Judge the AUDIO clock only (the show timeline can jump when the link reconnects or
          // re-times, which is not a stall): how far did currentTime advance vs. what the rates predict?
          const expected = (w.old * (w.at - w.t0) + w.nw * (now - w.at)) / 1000;
          w.hits = (a.currentTime - w.ct0) - expected < -this.o.hiccupJumpSec ? w.hits + 1 : 0;
          if (w.hits >= 2) {   // two samples in a row
            this.rateWatch = null; this.rateUnsafe = true; this.stats.rateHiccups = (this.stats.rateHiccups || 0) + 1;
            this.log("rate changes stall this device: seek-only mode");
            this.audio.playbackRate = 1; this.stats.rate = 1;
          }
        }
      }
      this.lastRaw = { err, t: now, ct: a.currentTime };
      if (this.resyncPending) {
        this.resyncPending = false;
        if (Math.abs(err) > 0.03 && now - this.lastSeekAt > 300) { this._seek(target, now, "resync", err); return; }
      }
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
          if (this.audio.exactSeek) { /* nothing to learn */ }
          else if (this.seekKind === "start") this.startLeadSec = Math.min(1.0, Math.max(0, this.startLeadSec - step));
          else this.seekLeadSec = Math.min(1.0, Math.max(0, this.seekLeadSec - step));
          this.pendingSeekCheck = null;
        }
      }

      const hardSeek = this.rateUnsafe ? this.o.unsafeSeekSec : this.o.hardSeekSec;
      if (Math.abs(e) > hardSeek && this.errs.length >= 3) {
        if (now - this.lastSeekAt > this.o.seekCooldownMs) this._seek(target, now, "err", e);
      } else if (this.errs.length >= this.o.errWindow) {
        // Decide only on a full window of samples taken at the current rate,
        // then start a fresh window: deciding on samples from before the last
        // rate change makes the loop overshoot and oscillate.
        const outside = this.nudging ? Math.abs(e) > this.o.rateExitSec : Math.abs(e) > this.o.rateEnterSec;
        let d = 0;
        if (outside) {
          this.nudging = true;
          const ae = Math.abs(e);
          const lim = ae > this.o.hugeErrSec ? this.o.maxRateDeltaHuge : ae > this.o.bigErrSec ? this.o.maxRateDeltaBig : this.o.maxRateDelta;
          d = Math.max(-lim, Math.min(lim, -e / this.o.correctionHorizonSec));
        } else {
          this.nudging = false;
        }
        // slow integrator: learns this device's clock drift vs the show.  It also
        // runs inside the deadband so a constant drift does not park the error at
        // the band edge.  Only from small errors -- seek residuals would wind it up.
        if (Math.abs(e) < this.o.driftLearnMaxErrSec && now - this.lastSeekAt > this.o.driftLearnAfterSeekMs) {
          const di = Math.max(-this.o.maxRateDelta, Math.min(this.o.maxRateDelta, -e / this.o.correctionHorizonSec));
          this.driftComp = Math.max(-this.o.maxDriftComp, Math.min(this.o.maxDriftComp, this.driftComp + this.o.driftGain * di));
        }
        // slew limit: no big jumps between decisions
        const want = 1 + this.driftComp + d, cur = this.audio.playbackRate || 1;
        this._setRate(Math.max(cur - this.o.maxRateStep, Math.min(cur + this.o.maxRateStep, want)));
        this.rateHist.push(this.audio.playbackRate || want);
        if (this.rateHist.length > 12) this.rateHist.shift();
        this.errs = [];
      }
      this._status("playing", e);
    }

    _status(mode, err, detail) {
      this.onStatus({
        mode, err, detail,
        file: this.state && this.state.file,
        offsetMs: this.clock.offset, rttMs: this.clock.rtt,
        rate: this.audio.playbackRate, path: this.audio.engineName || "element", clock: this.audio.clockPath || "currentTime",
        audLatMs: this.audio.audibleLatency == null ? null : this.audio.audibleLatency * 1000, seekLeadMs: this.seekLeadSec * 1000, startLeadMs: this.startLeadSec * 1000, driftPpm: this.driftComp * 1e6,
        seeks: this.stats.seeks, reconnects: this.stats.reconnects,
        connected: !!(this.ws && this.ws.readyState === 1),
      });
    }
  }

  // Tuning for iOS (every browser there is WebKit): a playbackRate change while playing can make
  // AVFoundation stall audio for ~80-300 ms (WebKit bug 163433, reproduced up to iOS 17; later versions
  // unconfirmed), so change the rate rarely and only for audible errors (>30 ms), with a horizon equal
  // to the minimum interval so one change finishes the job.  Real phone clocks are within ~50 ppm
  // (3 ms/min), so this means about one correction per ~10 minutes.  Seeks also gap: hard-seek limit 150 ms.
  const PROFILES = {
    ios: {
      rateEnterSec: 0.030, rateExitSec: 0.010, minRateIntervalMs: 15000, rateQuantum: 0.0003,
      correctionHorizonSec: 15,           // = minRateIntervalMs: one rate change removes the whole error
      maxRateDelta: 0.004, maxRateDeltaBig: 0.008, maxRateDeltaHuge: 0.015, bigErrSec: 0.06, hugeErrSec: 0.1,
      hardSeekSec: 0.15, driftGain: 0,    // no steady-state drift learning: it would mean constant rate changes
      disconnectGraceMs: 30000,
    },
  };

  const api = { PhoneSyncClient, ClockSync, DEFAULTS, PROFILES, median, encodePath };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PhoneSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
