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

  // Read a complete response, reporting real byte progress when the length is
  // known. Old browsers, missing lengths and encoded responses use indeterminate
  // progress. Preallocate one bounded buffer rather than retaining chunk copies.
  async function readAudioBytes(response, progress) {
    if (response.ok === false) throw Object.assign(new Error("HTTP " + response.status), { _net:true, httpStatus:response.status });
    const h = response.headers, total = h && Number(h.get("content-length"));
    const encoding = h && h.get("content-encoding");
    if (!Number.isSafeInteger(total) || total <= 0 || total > 32*1024*1024 ||
        (encoding && encoding !== "identity") || !response.body || !response.body.getReader) {
      const b = await response.arrayBuffer(); progress(100); return b;
    }
    const reader = response.body.getReader(), data = new Uint8Array(total);
    let n = 0;
    try {
      for (;;) {
        const r = await reader.read(); if (r.done) break;
        if (n + r.value.byteLength > total) throw Error("Audio response exceeded content length");
        data.set(r.value,n); n += r.value.byteLength;
        progress(Math.min(99,Math.floor(n/total*100)));
      }
      if (n !== total) throw Error("Incomplete audio response");
      progress(100); return data.buffer;
    } catch (e) {
      try { await reader.cancel(); } catch (_) {}
      throw e;
    } finally { try { reader.releaseLock(); } catch (_) {} }
  }

  const DEFAULTS = {
    tickMs: 200,
    hardSeekSec: 0.12,       // above this, seek instead of rate-nudging
    seekCooldownMs: 1500,
    rateEnterSec: 0.004,     // start nudging above 4 ms (of the filtered error)
    rateExitSec: 0.0015,     // stop nudging below 1.5 ms (hysteresis)
    correctionHorizonSec: 1.5, // aim to remove a LARGE error (>= fastErrSec) over ~1.5 s
    // 0.5.1 anti-hunting: the loop used to chase every 5-6 ms wobble of its input (FPP position
    // quantisation, outputTimestamp jitter) at 1/1.5 s gain = +-0.4 % rate swings.  Now:
    errEmaAlpha: 0.3,        // decisions (1/s) act on an EMA of the median error (time constant ~3 s); 1 = off (0.5.0 behaviour)
    emaResetSec: 0.04,       // a median this far from the EMA is a real change: take it at once (between slowErrSec and fastErrSec the filter fades out)
    slowHorizonSec: 12,      // small errors (<= slowErrSec) are removed over ~12 s ...
    slowErrSec: 0.006,
    fastHorizonSec: 3,       // time constant for errors >= fastErrSec (1.5 s rang: the loop has ~1.5 s of sampling+median+audio delay)
    fastErrSec: 0.012,       // ... errors >= 12 ms over correctionHorizonSec (1.5 s); linear in between
    maxRateStepSmall: 0.003, // per-decision slew limit while the error is small (< slowErrSec)
    maxRateDelta: 0.008,     // small errors: playbackRate within 0.992..1.008 (<14 cents of pitch while correcting)
    maxRateDeltaBig: 0.025,  // errors > bigErrSec (after a seek or Wi-Fi gap): up to 2.5 %, briefly
    hiccupJumpSec: 0.045,    // a rate change followed (within 2.5 s) by a position jump this big = this device stalls on rate changes
    unsafeSeekSec: 0.04,     // ...then: never touch the rate again, correct with seeks above this
    minRateIntervalMs: 0,    // iOS: every playbackRate change can cost a 80-300 ms audio hiccup (WebKit bug 163433) -> rare changes
    rateQuantum: 0.0002,     // ignore rate changes smaller than this
    maxRateStep: 0.02,       // slew limit: rate changes by at most this much per decision (no lurching)
    bigErrSec: 0.015,
    maxRateDeltaHuge: 0.05,  // errors > hugeErrSec (a seek landed off, slow phones): up to 5 %, for a second or two
    hugeErrSec: 0.04,
    driftLearnMaxErrSec: 0.015, // the drift integrator learns only from errors below this...
    driftLearnAfterSeekMs: 4000, // ...and not right after a seek (the residual is not drift)
    driftGain: 0.006,        // integrator gain per decision (0.5.1: was 0.02; with the slower proportional term and the EMA lag that rang with a ~50 s period)
    maxDriftComp: 0.01,      // learned clock-drift compensation limit (+-1 %). Real audio clocks differ by <0.05 %, but a software-paced master can be off by 0.5 %.
    staleMs: 1200,           // connected but no MultiSync callback for this long -> show paused/stopped
    disconnectGraceMs: 15000,// disconnected: keep free-running on the last anchor this long
    pingFastMs: 250,         // first pings, to converge quickly
    pingSlowMs: 2000,
    pingWindow: 32,          // keep this many samples (weighted regression over the low-RTT ones)
    errWindow: 5,            // median filter over audio position error
    // ---- 0.5.1: song changes with the screen locked --------------------------------------------
    // A hidden/locked page gets its window timers throttled (1/s, and 1/min after a few minutes without
    // audible sound -- which is exactly the gap between two songs), so a tick-driven "load the next song" ran
    // only after the phone was unlocked.  Now every event that can change what should be playing
    // (server state message, finished decode/load, element events) runs a tick at once, and the
    // regular tick comes from a Web Worker timer (not throttled like window timers).
    eventWake: true,
    workerTimer: true,
    reconnectMinMs: 500,
    reconnectMaxMs: 5000,
    // ---- self-healing (0.4.2): what a page reload used to reset ---------------------------------
    watchdog: true,
    reanchorCooldownMs: 10000, // the same reason does not re-anchor more often than this
    // 0.5.0: global budget across all reasons. A re-anchor's forced seek is audible; more than
    // reanchorBudget of them per reanchorBudgetWindowMs means the watchdog is fighting something it
    // cannot fix, so further ones are "soft" (learned state reset, no forced seek) and the next audible
    // one waits a backoff that doubles each time (reset once a whole window passes quietly).
    // Reloads (load-stuck, seek-stuck) are not budgeted: without them there is no audio at all.
    reanchorBudget: 3,
    reanchorBudgetWindowMs: 300000,
    reanchorBackoffMs: 30000,
    reanchorBackoffMaxMs: 600000,
    stuckErrSec: 0.02,       // |error| above this for stuckMs without a seek = something is wrong
    stuckMs: 12000,
    biasErrSec: 0.010,       // error of the same sign and above this for biasMs = a bias the loop cannot remove
    biasMs: 30000,
    biasMsDrift: 15000,      // ...sooner when the learned drift is implausibly large (|drift| > suspectDriftComp)
    suspectDriftComp: 0.002, // real audio clocks differ by < 0.05 %
    songDriftResetComp: 0.003, // at a song start a learned drift beyond this is discarded
    pinRateDelta: 0.0075,    // playbackRate pinned at +-0.75 % or more for pinMs
    pinMs: 15000,
    seekStuckMs: 6000,       // element: seeking never finishes
    loadStuckMs: 20000,      // no metadata after this long: load again
    rateUnsafeRetryMs: 600000, // seek-only mode (rate changes stalled once) is retried after this (doubles per strike, max x8)
    clockMaxAgeMs: 60000,    // clock samples older than this are not used
    clockStepSlackMs: 10,    // a clock sample off by more than slack + rtt/2 + rtt_best/2 is inconsistent
    clockStepConfirm: 3,     // this many consistent inconsistent samples in a row = the offset really stepped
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
    constructor(windowSize, opts) {
      opts = opts || {};
      this.samples = [];
      this.windowSize = windowSize;
      this.maxAgeMs = opts.maxAgeMs || 30000;
      this.stepSlackMs = opts.stepSlackMs == null ? 10 : opts.stepSlackMs;
      this.stepConfirm = opts.stepConfirm || 3;
      this.suspects = [];
      this.steps = 0;
      this.offset = null; // server - local (ms)
      this.rtt = null;
      this.fit = null; this.skewPpm = 0; this.uncMs = null;
      this.skewMinSpanMs = opts.skewMinSpanMs || 8000;
      this.maxSkew = (opts.maxSkewPpm || 300) * 1e-6;
    }
    // 0.5.0: weighted regression instead of "lowest RTT wins". Samples whose round trip is close to
    // the best one (rtt <= min + max(2 ms, min/2), at least the best 4) are fitted with weights
    // 1/(1 + rtt - min)^2: offset at "now", plus the clock skew (server vs this phone's monotonic clock,
    // only once the samples span > skewMinSpanMs; clamped to +-maxSkewPpm). uncertainty = min/2 + rms.
    _pick() {
      const S = this.samples;
      let minR = Infinity; for (const x of S) minR = Math.min(minR, x.rtt);
      let use = S.filter((x) => x.rtt <= minR + Math.max(2, 0.5 * minR));
      if (use.length < 4) use = S.slice().sort((p, q) => p.rtt - q.rtt).slice(0, 4);
      const x0 = S[S.length - 1].t;
      let sw = 0, sx = 0, sy = 0;
      for (const x of use) { const w = 1 / Math.pow(1 + x.rtt - minR, 2); x.w = w; sw += w; sx += w * (x.t - x0); sy += w * x.off; }
      const mx = sx / sw, my = sy / sw;
      let sxx = 0, sxy = 0;
      for (const x of use) { const dx = x.t - x0 - mx; sxx += x.w * dx * dx; sxy += x.w * dx * (x.off - my); }
      const span = use.length ? Math.max(...use.map((x) => x.t)) - Math.min(...use.map((x) => x.t)) : 0;
      let b = 0;
      if (use.length >= 4 && span > this.skewMinSpanMs && sxx > 0) b = Math.max(-this.maxSkew, Math.min(this.maxSkew, sxy / sxx));
      const a = my - b * mx;            // offset at x0 (the newest sample)
      let r2 = 0; for (const x of use) { const e = x.off - (a + b * (x.t - x0)); r2 += x.w * e * e; }
      this.fit = { a, b, x0, n: use.length };
      this.offset = a;
      this.rtt = minR;
      this.skewPpm = b * 1e6;
      this.uncMs = minR / 2 + Math.sqrt(r2 / sw);
    }
    // server - local at local time t (ms). Without a fit (no samples, or a test that set .offset) = .offset.
    offsetAt(t) {
      if (!this.fit || this.offset === null) return this.offset;
      if (this.offset !== this.fit.a) return this.offset; // overridden from outside
      return this.fit.a + this.fit.b * (t - this.fit.x0);
    }
    // Returns null (normal), "suspect" (this sample disagrees with the current estimate beyond what
    // its round trip can explain) or "step" (several in a row agree with each other: the offset moved,
    // e.g. the phone's monotonic clock paused during sleep, or the server restarted).
    add(c0, s, r, c1) {
      const rtt = (c1 - c0) - (r - s);
      const off = ((s - c0) + (r - c1)) / 2;
      if (rtt < 0 || !isFinite(off)) return null;
      if (this.offset !== null) {
        // an asymmetric path can fake at most rtt/2 of offset error, so more than that is a real change
        const tol = this.stepSlackMs + rtt / 2 + this.rtt / 2;
        if (Math.abs(off - this.offsetAt((c0 + c1) / 2)) > tol) {
          this.suspects.push({ rtt, off, t: (c0 + c1) / 2 });
          if (this.suspects.length > 8) this.suspects.shift();
          const n = this.stepConfirm;
          if (this.suspects.length >= n) {
            const last = this.suspects.slice(-n);
            const lo = Math.min(...last.map((x) => x.off)), hi = Math.max(...last.map((x) => x.off));
            if (hi - lo <= this.stepSlackMs + Math.max(...last.map((x) => x.rtt)) / 2) {
              this.samples = last.slice(); this._pick(); this.suspects = []; this.steps++;
              return "step";
            }
          }
          return "suspect";
        }
      }
      this.suspects = [];
      this.samples.push({ rtt, off, t: (c0 + c1) / 2 });
      if (this.samples.length > this.windowSize) this.samples.shift();
      // old samples go stale (a sleeping phone, a long Wi-Fi outage): the newest always stays
      this.samples = this.samples.filter((x) => c1 - x.t <= this.maxAgeMs);
      this._pick();
      return null;
    }
    reset() { this.samples = []; this.suspects = []; this.offset = null; this.rtt = null; this.fit = null; this.skewPpm = 0; this.uncMs = null; }
  }

  class PhoneSyncClient {
    constructor(opts) {
      this._tuning = Object.assign({}, opts.tuning || {});
      this.o = this._optionsFor(opts.audio);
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
      this.clock = new ClockSync(this.o.pingWindow, { maxAgeMs: this.o.clockMaxAgeMs, stepSlackMs: this.o.clockStepSlackMs, stepConfirm: this.o.clockStepConfirm });
      this.t0 = this.now();     // session start (diagnostics: when did a re-anchor happen)
      this.wd = { stuckSince: 0, pinSince: 0, sign: 0, signSince: 0, seekingSince: 0, loadingSince: 0, last: {} };
      this.reanchorLog = [];    // [{reason, t}] most recent last
      this.reanchorPending = false;
      this.rateUnsafe = false; this.rateUnsafeAt = 0; this.unsafeStrikes = 0;
      this.state = null;        // last "state" message
      this.loadedFile = null;
      this.audioProbeFetch = opts.audioProbeFetch || (root.fetch && ((url, init) => root.fetch(url, init)));
      this._audioProbe = null;
      this.prefetched = new Set();
      this.errs = [];
      this.nudging = false;
      this.ef = null; this.lastDecisionAt = -1e9;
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
      this.lastErr = null; this.playMode = "idle";
      this.stats = { seeks: 0, reconnects: 0, rate: 1, reanchors: 0, clockSteps: 0, driftResets: 0, rateRetries: 0, wdSuppressed: 0 };
      this.budget = { log: [], until: 0, backoff: this.o.reanchorBackoffMs };
      this.seekLog = [];        // [now, target, reason, median err before] (debug/measurement)
      this.rateHist = [];       // last rate decisions (diagnostics)
      if (this.audio && this.audio.exactSeek) { this.seekLeadSec = 0; this.startLeadSec = 0; }
      this._lastTickAt = -1e9; this._inTick = false; this._wakes = 0; this._worker = null;
      this._hookAudio(this.audio);
    }
    // Events from the audio side that mean "something finished loading / ended": run a tick now.
    _hookAudio(a) {
      if (!a) return;
      try { a.onReady = () => this._wake("ready"); } catch (e) {}
      if (typeof a.addEventListener === "function" && !a._psHooked) {
        a._psHooked = true;
        for (const ev of ["loadedmetadata", "canplay", "ended", "emptied"]) a.addEventListener(ev, () => { if (this.audio === a) this._wake(ev); });
      }
    }
    // Run a tick right now (not from a timer): called by events, so it is not subject to timer throttling.
    _wake(why) {
      if (!this.o.eventWake || !this.running || this._inTick) return;
      this._wakes++;
      this._tick();
    }

    start() {
      if (this.running) return;
      this.running = true;
      this._connect();
      this._tickTimer = setInterval(() => this._timerTick(), this.o.tickMs);
      this._startWorkerTimer();
      this._telTimer = setInterval(() => this._maybeTel(), 1000);
    }
    _timerTick() { if (this.now() - this._lastTickAt >= this.o.tickMs * 0.5) this._tick(); }   // window + worker timer: whichever fires first
    _startWorkerTimer() {
      if (!this.o.workerTimer || this._worker || typeof root.Worker !== "function" || !root.Blob || !root.URL || !root.URL.createObjectURL) return;
      try {
        const url = root.URL.createObjectURL(new root.Blob(["let t=0;onmessage=function(e){clearInterval(t);if(e.data>0)t=setInterval(function(){postMessage(0)},e.data)}"], { type: "text/javascript" }));
        const w = new root.Worker(url);
        w.onmessage = () => { if (this.running) this._timerTick(); };
        w.postMessage(this.o.tickMs);
        this._worker = w; this._workerUrl = url;
      } catch (e) { this._worker = null; }
    }
    stop() {
      if(this.o.platform==="ios"){this._lookaheadFile=null;this._preparedFile=null;}
      this.running = false; this._audioProbe = null; this._cancelNextFetch(); this.prefetched.clear(); this.lastErr = null; this.playMode = "idle";
      if (this._worker) { try { this._worker.postMessage(0); this._worker.terminate(); } catch (e) {} try { root.URL.revokeObjectURL(this._workerUrl); } catch (e) {} this._worker = null; }
      clearInterval(this._tickTimer);
      clearInterval(this._telTimer);
      clearTimeout(this._pingTimer);
      clearTimeout(this._reconnectTimer);
      if (this.ws) try { this.ws.close(); } catch (e) {}
      try { this.audio.pause(); } catch (e) {}
    }
    // The in-page equivalent of reloading the page: drop every piece of learned/measured session
    // state that could be wrong (drift, seek leads, latency history, rate-change watch, filter
    // windows) and put the audio back on the show with ONE seek on the next measurement, whatever
    // the error looks like.  `opts.reload` also re-loads the audio source (element stuck seeking/loading).
    // Returns false (and does nothing) if the same reason fired within reanchorCooldownMs.
    _reanchor(reason, opts) {
      const now = this.now(), w = this.wd;
      if (w.last[reason] != null && now - w.last[reason] < this.o.reanchorCooldownMs) return false;
      w.last[reason] = now;
      const reload = !!(opts && opts.reload), B = this.budget, o = this.o;
      B.log = B.log.filter((t) => now - t < o.reanchorBudgetWindowMs);
      if (!B.log.length && now >= B.until) B.backoff = o.reanchorBackoffMs;   // quiet for a whole window: forgive
      const soft = !reload && (B.log.length >= o.reanchorBudget || now < B.until);
      if (soft) {
        this.stats.wdSuppressed++;
        if (now >= B.until) { B.until = now + B.backoff; B.backoff = Math.min(B.backoff * 2, o.reanchorBackoffMaxMs); }
      } else if (!reload) B.log.push(now);
      this.stats.reanchors++;
      this.reanchorLog.push({ reason: soft ? reason + "(soft)" : reason, t: now });
      if (this.reanchorLog.length > 8) this.reanchorLog.shift();
      this.log("watchdog re-anchor: " + reason + (soft ? " (soft: over budget, no forced seek)" : ""));
      this.driftComp = 0; this.errs = []; this.nudging = false; this.rateWatch = null; this.lastRaw = null;
      this.seekResiduals = []; this.pendingSeekCheck = null; this.resyncPending = false;
      this._wdClear();
      this.lastSeekAt = -1e9;
      if (!(this.audio && this.audio.exactSeek)) { this.seekLeadSec = 0.08; this.startLeadSec = 0.12; }
      try { if (this.audio && this.audio.reanchor) this.audio.reanchor(reason); } catch (e) {}
      if (reload) { this.loadedFile = null; }
      else if (!soft) this.reanchorPending = true;
      return true;
    }
    budgetLeft() {
      const now = this.now(), B = this.budget;
      if (now < B.until) return 0;
      return Math.max(0, this.o.reanchorBudget - B.log.filter((t) => now - t < this.o.reanchorBudgetWindowMs).length);
    }
    _wdClear() { const w = this.wd; w.stuckSince = 0; w.pinSince = 0; w.sign = 0; w.signSince = 0; w.seekingSince = 0; }
    // Always-on, cheap: every song start is a fresh anchor.
    _songStart(now) {
      this.errs = []; this.nudging = false; this.rateWatch = null; this.lastRaw = null;
      this.resyncPending = false; this.reanchorPending = false; this.pendingSeekCheck = null; this.seekResiduals = [];
      this._wdClear(); this.wd.loadingSince = now;
      if (Math.abs(this.driftComp) > this.o.songDriftResetComp) { this.driftComp = 0; this.stats.driftResets++; }
      if(this.o.platform==="ios"){this._lookaheadFile=null;this._preparedFile=null;}
      if (this.prefetched) this.prefetched.delete(this.loadedFile); // it is playing now: a later announcement must prefetch again
      if (this._nextFetch && this._nextFetch.file === this.loadedFile) this._cancelNextFetch();
    }
    setUserOffsetMs(ms) {
      const next = ms / 1000;
      if (next === this.userOffsetSec) return;
      this.userOffsetSec = next; this.errs = []; this.ef = null;
      // A manually moved target is not oscillator drift. Keep the existing
      // learned estimate, but do not train it on the settling transient.
      this.manualOffsetAt = this.now();
    }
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
    _optionsFor(a) {
      const ios = this._tuning.platform === "ios";
      this.controlProfile = ios ? (a && a.exactSeek ? "ios-webaudio" : "ios-element") : "default";
      return Object.assign({}, DEFAULTS, ios ? (a && a.exactSeek ? PROFILES.iosWebAudio : PROFILES.ios) : {}, this._tuning);
    }
    // Swap the audio backend at run time (Web Audio -> <audio> element fallback).
    setAudio(a) {
      try { this.audio.pause(); } catch (e) {}
      this._cancelNextFetch(); this.prefetched.clear();
      this.audio = a; this._hookAudio(a); this.loadedFile = null; this._audioProbe = null; this.errs = []; this.lastSeekAt = -1e9; this.nudging = false;
      this.pendingSeekCheck = null; this.wasStalled = false;
      this.o = this._optionsFor(a); this.driftComp = 0; this.ef = null; this.rateWatch = null;
      this.rateUnsafe = false; this.lastRateAt = -1e9;
      this._status("loading", null);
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
        const ev = this.clock.add(c0, m.s, m.r, this.now());
        if (ev === "suspect") { this.pingsSent = Math.min(this.pingsSent, 6); this._schedulePing(this.o.pingFastMs); } // confirm quickly
        else if (ev === "step") {
          this.stats.clockSteps++; this.pingsSent = Math.min(this.pingsSent, 6);
          if (this.o.watchdog) this._reanchor("clock-step");
        }
      } else if (m.t === "state") {
        if (this.state && m.epoch !== this.state.epoch) this.resync();   // fppd restarted / new run: one clean seek
        const prev = this.state;
        this.state = m;
        const changed = !prev || prev.file !== m.file || prev.playing !== m.playing || prev.epoch !== m.epoch;
        if (changed) this.log("show state: epoch " + m.epoch + ", " + (m.playing ? "playing" : "stopped") + ", pos " + m.pos + ", " + m.file);
        // A repeated file is a new play instance even though its URL is unchanged.
        // Native iOS media elements can remain stuck at end-of-media after a seek
        // back to the start. Reload only on an authoritative near-end -> earlier
        // timeline transition; normal mid-song seeks and Web Audio keep their path.
        const a = this.audio;
        let repeat = false;
        if (changed && prev && m.playing && m.file === prev.file && m.file === this.loadedFile &&
            this.o.platform === "ios" && a && !a.exactSeek && Number.isFinite(a.duration) && a.duration > 0 &&
            Number.isFinite(m.pos) && Number.isFinite(prev.pos)) {
          const oldPos = prev.pos + (prev.playing && Number.isFinite(m.at) && Number.isFinite(prev.at) ?
            Math.max(0, (m.at - prev.at) / 1000) : 0);
          repeat = (oldPos >= a.duration - 3 || a.ended === true) &&
            oldPos - m.pos > 2 && m.pos < a.duration - 1;
          if (repeat) {
            this.log("same-song restart: reloading native iOS media element, " + oldPos.toFixed(2) + " -> " + m.pos.toFixed(2) + " s");
            this.loadedFile = null;
            this._audioProbe = null;
          }
        }
        if (changed || repeat) this._wake("state");   // a song change must not wait for a (throttled) timer
      } else if (m.t === "prepare" && m.file) {
        if(this.o.platform==="ios"){this.log("FPP prepare: "+m.file);if(m.file!==this.loadedFile&&(!this.state||m.file!==this.state.file)){this._lookaheadFile=null;this._preparedFile=m.file;}}
        this._prefetch(m.file);
      } else if (m.t === "hello") {
        this.serverVersion = typeof m.version === "string" ? m.version : null;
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
        playMode: this.playMode, controlProfile: this.controlProfile,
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
        reanchors: this.stats.reanchors, clockSteps: this.stats.clockSteps, driftResets: this.stats.driftResets,
        rateRetries: this.stats.rateRetries, upS: Math.round((this.now() - this.t0) / 1000),
        wakes: this._wakes, worker: this._worker ? 1 : 0, wdSuppressed: this.stats.wdSuppressed, wdBudgetLeft: this.budgetLeft(), wdBackoffS: Math.max(0, Math.round((this.budget.until - this.now()) / 1000)),
        clkUncMs: this.clock.uncMs == null ? null : r3(this.clock.uncMs), clkSkewPpm: Math.round(this.clock.skewPpm || 0),
        wdWhy: this.reanchorLog.slice(-3).reverse().map((x) => x.reason + "@" + Math.round((x.t - this.t0) / 1000) + "s").join(", "),
        plat: this.o.platform || "",
        vis: root.document && root.document.visibilityState || "",
        ...(a.diag ? a.diag() : {}),
        ...(this.extraDiag || {}),   // the page's last Auto-sync measurement (calRawMs ...), shown on status.html
        rh: this.rateHist.map((x) => x.toFixed(4)).join(" "),
      };
    }

    // fppd announced the next file (MultiSync "open"): pull it into the HTTP cache now so the
    // <audio> element can start it from cache at the track change instead of after a download.
    nextAudioStatus() {
      const a = this.audio;
      if (a && typeof a.prefetchStatus === "function") return a.prefetchStatus();
      const n = this._nextFetch;
      return n && n.file !== this.loadedFile && (!this.state || n.file !== this.state.file) ? n : null;
    }
    _cancelNextFetch() {
      const n = this._nextFetch; this._nextFetch = null;
      if (n) { clearTimeout(n.timer); if (n.controller) try { n.controller.abort(); } catch (_) {} }
    }
    // iOS Preview ports 0.6.69 advisory lookahead; FPP prepare takes precedence.
    prefetchLookahead(file) {
      if(this.o.platform!=="ios"||!this.running||!file||this._preparedFile)return;
      this._lookaheadFile=file;this.log("playlist lookahead: "+file);this._prefetch(file);
    }
    cancelLookahead(file) {
      if(this.o.platform!=="ios"||this._lookaheadFile!==file||!file||file===this.loadedFile||(this.state&&file===this.state.file))return;
      this._lookaheadFile=null;
      const url=this.audioBase+encodePath(file);
      if(this.audio&&typeof this.audio.cancelPrefetch==="function")this.audio.cancelPrefetch(url);
      if(this._nextFetch&&this._nextFetch.file===file)this._cancelNextFetch();
      this.prefetched.delete(file);this.log("playlist lookahead canceled: "+file);
    }
    _prefetch(file) {
      // An open for the current song isn't background loading.
      if (file === this.loadedFile || (this.state && this.state.playing && file === this.state.file)) return;
      const url = this.audioBase + encodePath(file);
      if (this.audio && typeof this.audio.prefetch === "function") {
        const prior = this.audio.prefetchStatus && this.audio.prefetchStatus();
        const reportsProgress = typeof this.audio.prefetchStatus === "function";
        if (reportsProgress ? prior && prior.url === url && prior.phase !== "failed" : this.prefetched.has(file)) return;
        this.stats.prefetches = (this.stats.prefetches || 0) + 1;
        try { this.audio.prefetch(url); if (!reportsProgress) { this.prefetched.clear(); this.prefetched.add(file); } } catch (e) {}
        return;
      }
      if (this._nextFetch && this._nextFetch.file === file && this._nextFetch.phase !== "failed") return;
      this._cancelNextFetch();
      const n = this._nextFetch = {file, url, phase:"loading", percent:null};
      n.controller = typeof root.AbortController === "function" ? new root.AbortController() : null;
      this.stats.prefetches = (this.stats.prefetches || 0) + 1;
      try {
        const f = root.fetch;
        if (!f) { n.phase = "failed"; return; }
        const init = { cache: "force-cache" }; if (n.controller) init.signal = n.controller.signal;
        const timeout = new Promise((_,reject) => { n.timer = setTimeout(() => { if (n.controller) n.controller.abort(); reject(Error("Prefetch timed out")); },30000); });
        Promise.race([Promise.resolve().then(() => f(url,init)).then(r => readAudioBytes(r,p => { n.percent = p; })), timeout]).then(
          () => { n.phase = "loaded"; n.percent = 100; },
          () => { n.phase = "failed"; n.percent = null; }
        ).finally(() => clearTimeout(n.timer));
      } catch (e) { n.phase = "failed"; }
    }

    // ---- control loop -----------------------------------------------------
    serverNow(t = this.now()) { const o = this.clock.offsetAt(t); return o === null ? null : t + o; }

    // Where the show is at performance-clock time `t` (ms), by the same state as showPosition(); null if unknown.  (calibration)
    showPositionAtPerf(t) {
      const st = this.state, o = this.clock.offsetAt(t);
      if (!st || o === null || !st.playing || !st.file) return null;
      return st.pos + (t + o - st.at) / 1000;
    }

    // Where the show is right now (s), or null if nothing should be playing.
    showPosition(t = this.now()) {
      const st = this.state, sn = this.serverNow(t);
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

    _seek(target, now, reason, errBefore, targetAt = now) {
      // The requested position is defined at targetAt, not the later setter.
      // Advance only by elapsed monotonic time; never add a fixed browser offset.
      target += Math.max(0, this.now() - targetAt) / 1000;
      this.seekLog.push([now, target, reason || "?", errBefore == null ? null : errBefore]);
      if (this.seekLog.length > 200) this.seekLog.shift();
      this.seekKind = reason === "start" ? "start" : "seek";
      const lead = this.audio.exactSeek ? 0 : (this.seekKind === "start" ? this.startLeadSec : this.seekLeadSec);
      this.lastErr = null;
      this.audio.currentTime = Math.max(0, target + lead);
      this.lastSeekAt = now;
      this.errs = [];
      this.nudging = false;
      this.rateWatch = null;
      this._wdClear();
      this._setRate(1 + this.driftComp, true);
      this.stats.seeks++;
      this.pendingSeekCheck = now + 700; // measure residual to learn seek latency
      this.seekResiduals = [];
    }

    _tick() {
      if (this._inTick) return;
      this._inTick = true; this._lastTickAt = this.now();
      try { this._tickBody(); } finally { this._inTick = false; }
    }
    // Probe only failed/stuck loads, not healthy playback. HEAD avoids re-downloading the song.
    // A confirmed 404/410 is retried cheaply every 15 s; a new track is never blocked.
    _checkAudioUnavailable(file, a, now) {
      let p = this._audioProbe;
      if (!p || p.file !== file || p.audio !== a) this._audioProbe = p = { file, audio: a, missing: false, pending: false, next: 0 };
      if (!this.audioProbeFetch) return false;
      if (!p.pending && now >= p.next) {
        p.pending = true; p.next = now + 15000;
        const controller = typeof root.AbortController === "function" ? new root.AbortController() : null;
        const init = { method: "HEAD", cache: "no-store" }; if (controller) init.signal = controller.signal;
        let timer;
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => { if (controller) controller.abort(); reject(new Error("HEAD timeout")); }, 5000); });
        Promise.race([Promise.resolve().then(() => this.audioProbeFetch(this.audioBase + encodePath(file), init)), timeout]).then(r => {
          if (this._audioProbe !== p || this.loadedFile !== file || this.audio !== a || !this.state || this.state.file !== file) return;
          if (r.status === 404 || r.status === 410) {
            if (!p.missing) this.log("show audio unavailable (HTTP " + r.status + "): " + file);
            p.missing = true; this.lastErr = null;
          } else if (r.ok && p.missing) {
            this.log("show audio available again: " + file); this.loadedFile = null; this._audioProbe = null;
          }
        }, () => {}).finally(() => { clearTimeout(timer); p.pending = false; if (this._audioProbe === p || this.loadedFile === null) this._wake("audio-probe"); });
      }
      return p.missing || p.pending;
    }
    _tickBody() {
      const now = this.now();
      const pos = this.showPosition(now);
      const st = this.state;
      const a = this.audio;
      let immediateHandoff = false;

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
      if (this.rateUnsafe && this.o.rateUnsafeRetryMs && now - this.rateUnsafeAt > this.o.rateUnsafeRetryMs * (1 << Math.min(3, Math.max(0, this.unsafeStrikes - 1)))) {
        this.rateUnsafe = false; this.stats.rateRetries++;   // one stall must not disable rate control for the whole session
      }
      if (st.file !== this.loadedFile) {
        this.loadedFile = st.file; this._audioProbe = null;
        this._songStart(now);
        this.prebuffered = false;
        a.src = this.audioBase + encodePath(st.file);
        try { a.load && a.load(); } catch (e) {}
        this.errs = [];
        this.lastSeekAt = -1e9;
        immediateHandoff = this.o.platform === "ios" && a.exactSeek && a.immediatePredecodedHandoff && a.readyState >= 4;
        if (!immediateHandoff) { this._status("loading", null); return; }
        // A completed predecode is available NOW. Use the same authoritative
        // FPP target in this tick rather than waiting for onReady or a timer.
      }
      if (a.readyState < 1) {   // no metadata yet
        // Web Audio owns bounded fetch/decode attempts; don't reset an active
        // attempt at the native element's shorter watchdog deadline.
        const stuck = this.o.watchdog && !a.loadInFlight && this.wd.loadingSince !== null && now - this.wd.loadingSince > this.o.loadStuckMs;
        if ((a.error || stuck || this._audioProbe) && this._checkAudioUnavailable(st.file, a, now)) {
          this._status(this._audioProbe && this._audioProbe.missing ? "audio-unavailable" : "loading", null); return;
        }
        if (stuck) this._reanchor("load-stuck", { reload: true });
        this._status("loading", null); return;
      }
      this._audioProbe = null; this.wd.loadingSince = 0;
      if (this.o.watchdog && a.health) {   // the player's own consistency checks (context clock vs wall clock, output latency step)
        const why = a.health();
        if (why) this._reanchor(why);
      }
      let target = pos + this.userOffsetSec + this.globalOffsetSec;
      if (a.duration && isFinite(a.duration) && (a.exactSeek ? target >= a.duration : target > a.duration + 0.5)) {
        if (!a.paused) a.pause();
        this._status("ended", null);
        return;
      }
      // An exhausted buffer is silent even if its schedule extrapolates.
      // A repeated timeline can start it again without fetching the PCM.
      if (a.exactSeek && a.ended && target >= a.duration - 0.15) {
        this._status("ended", null);
        return;
      }
      if (a.exactSeek && a.ended) a.pause();
      if (a.paused) {
        this.reanchorPending = false;
        this._seek(target, now, "start");
        if (!immediateHandoff) this._status("buffering", null);
        const p = a.play();
        if (immediateHandoff) {
          this.log("predecoded handoff scheduled: " + st.file + " (same tick, " + (this.now()-now).toFixed(1) + " ms processing; graph lead " + Math.round(a.startLeadSec*1000) + " ms)");
          this._status("playing", null);
        }
        if (p && p.catch) p.catch((e) => { if (this.audio === a && this.running) this._status("blocked", null, String(e)); });
        return;
      }
      if (a.seeking) {
        const w = this.wd;
        if (!w.seekingSince) w.seekingSince = now;
        else if (this.o.watchdog && now - w.seekingSince > this.o.seekStuckMs) this._reanchor("seek-stuck", { reload: true });
        this._status("buffering", null);
        return;
      }
      this.wd.seekingSince = 0;
      if (!a.exactSeek && a.readyState < 3) { this._status("buffering", null); return; }

      // Compare the show and audible clocks at the SAME monotonic instant.
      // Native media exposes only a getter; bracket it. Web Audio provides its
      // own sample time from the context read, before latency filtering.
      const p0 = this.now(), ct = a.currentTime, p1 = this.now();
      const paired = a.exactSeek && Number.isFinite(a.positionSampleAt) &&
        a.positionSampleAt >= p0 && a.positionSampleAt <= p1;
      const sampleAt = paired ? a.positionSampleAt : (p0 + p1) / 2;
      const oldOffset = this.clock.offsetAt(now), newOffset = this.clock.offsetAt(sampleAt);
      target += (sampleAt - now + (oldOffset != null && newOffset != null ? newOffset - oldOffset : 0)) / 1000;
      this.sampleLagMs = sampleAt - now;
      this.sampleSpanMs = paired && Number.isFinite(a.positionSampleSpanMs) ? a.positionSampleSpanMs : p1 - p0;
      const err = ct - target;
      if (this.rateWatch) {   // did the last rate change stall the audio?
        const w = this.rateWatch, dt = (sampleAt - w.at) / 1000;
        if (dt > 2.5) this.rateWatch = null;
        else if (dt > 0.15 && !a.exactSeek) {   // a Web Audio schedule cannot stall on a rate change
          // Judge the AUDIO clock only (the show timeline can jump when the link reconnects or
          // re-times, which is not a stall): how far did currentTime advance vs. what the rates predict?
          const expected = (w.old * (w.at - w.t0) + w.nw * (sampleAt - w.at)) / 1000;
          w.hits = (ct - w.ct0) - expected < -this.o.hiccupJumpSec ? w.hits + 1 : 0;
          if (w.hits >= 2) {   // two samples in a row
            this.rateWatch = null; this.rateUnsafe = true; this.rateUnsafeAt = now; this.unsafeStrikes++; this.stats.rateHiccups = (this.stats.rateHiccups || 0) + 1;
            this.log("rate changes stall this device: seek-only mode");
            this.audio.playbackRate = 1; this.stats.rate = 1;
          }
        }
      }
      this.lastRaw = { err, t: sampleAt, ct };
      if (this.reanchorPending) { this.reanchorPending = false; this._seek(target, now, "reanchor", err, sampleAt); return; }
      if (this.resyncPending) {
        this.resyncPending = false;
        if (Math.abs(err) > 0.03 && now - this.lastSeekAt > 300) { this._seek(target, now, "resync", err, sampleAt); return; }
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

      if (this._watchdog(now, e, a)) return;
      const hardSeek = this.rateUnsafe ? this.o.unsafeSeekSec : this.o.hardSeekSec;
      if (Math.abs(e) > hardSeek && this.errs.length >= 3) {
        if (now - this.lastSeekAt > this.o.seekCooldownMs) this._seek(target, now, "err", e, sampleAt);
      } else if (this.errs.length >= this.o.errWindow) {
        // Decide only on a full window of samples taken at the current rate,
        // then start a fresh window: deciding on samples from before the last
        // rate change makes the loop overshoot and oscillate.
        // filtered error: EMA of the per-second median (reset after a seek / a pause in decisions / a real jump)
        if (this.ef === null || this.lastSeekAt > this.lastDecisionAt || now - this.lastDecisionAt > 2500 || Math.abs(e - this.ef) > this.o.emaResetSec) this.ef = e;
        else {
          // the filter gives way as the error (or its change since the last decision) grows: a real error is followed at once (no lag, no overshoot)
          const u = Math.max(0, Math.min(1, (Math.max(Math.abs(e), Math.abs(e - this.ef)) - this.o.slowErrSec) / Math.max(1e-6, this.o.fastErrSec - this.o.slowErrSec)));
          this.ef += (this.o.errEmaAlpha + (1 - this.o.errEmaAlpha) * u) * (e - this.ef);
        }
        this.lastDecisionAt = now;
        const ef = this.ef, aef = Math.abs(ef);
        const outside = this.nudging ? aef > this.o.rateExitSec : aef > this.o.rateEnterSec;
        let d = 0;
        if (outside) {
          this.nudging = true;
          const lim = aef > this.o.hugeErrSec ? this.o.maxRateDeltaHuge : aef > this.o.bigErrSec ? this.o.maxRateDeltaBig : this.o.maxRateDelta;
          // gain schedule: gentle for small errors (their input is mostly noise), firm for real ones
          const u = Math.max(0, Math.min(1, (aef - this.o.slowErrSec) / Math.max(1e-6, this.o.fastErrSec - this.o.slowErrSec)));
          const horizon = this.o.slowHorizonSec + u * (this.o.fastHorizonSec - this.o.slowHorizonSec);
          d = Math.max(-lim, Math.min(lim, -ef / horizon));
        } else {
          this.nudging = false;
        }
        // slow integrator: learns this device's clock drift vs the show.  It also
        // runs inside the deadband so a constant drift does not park the error at
        // the band edge.  Only from small errors -- seek residuals would wind it up.
        if (aef < this.o.driftLearnMaxErrSec && now - this.lastSeekAt > this.o.driftLearnAfterSeekMs && now - (this.manualOffsetAt ?? -Infinity) > 10000) {
          const di = Math.max(-this.o.maxRateDelta, Math.min(this.o.maxRateDelta, -ef / this.o.correctionHorizonSec));
          this.driftComp = Math.max(-this.o.maxDriftComp, Math.min(this.o.maxDriftComp, this.driftComp + this.o.driftGain * di));
        }
        // slew limit: no big jumps between decisions
        const want = 1 + this.driftComp + d, cur = this.audio.playbackRate || 1;
        const step = aef < this.o.slowErrSec ? this.o.maxRateStepSmall : this.o.maxRateStep;
        this._setRate(Math.max(cur - step, Math.min(cur + step, want)));
        this.rateHist.push(this.audio.playbackRate || want);
        if (this.rateHist.length > 12) this.rateHist.shift();
        this.errs = [];
      }
      this._status("playing", e);
    }

    // Error-pattern watchdog.  Each rule describes a state the normal loop cannot get out of by itself.
    _watchdog(now, e, a) {
      const o = this.o, w = this.wd;
      if (!o.watchdog) return false;
      const ae = Math.abs(e);
      const rarely = !!o.minRateIntervalMs || this.rateUnsafe;   // iOS / seek-only: a large steady error is by design
      // 1. a clearly audible error that neither rate nudges nor seeks have removed for a long time
      const stuckErr = rarely ? Math.max(0.06, 1.5 * (this.rateUnsafe ? o.unsafeSeekSec : o.rateEnterSec)) : Math.max(o.stuckErrSec, 2 * o.rateEnterSec);
      const stuckMs = Math.max(o.stuckMs, 2.5 * (o.minRateIntervalMs || 0));
      if (ae > stuckErr && now - this.lastSeekAt > 2000) {
        if (!w.stuckSince) w.stuckSince = now;
        else if (now - w.stuckSince > stuckMs) return this._reanchor("stuck-error");
      } else w.stuckSince = 0;
      if (rarely) return false;
      // 2. rate pinned near its limit: wrong learned drift, or the audio does not follow the rate
      if (Math.abs((a.playbackRate || 1) - 1) >= o.pinRateDelta && now - this.lastSeekAt > 3000) {
        if (!w.pinSince) w.pinSince = now;
        else if (now - w.pinSince > o.pinMs) return this._reanchor("rates-pinned");
      } else w.pinSince = 0;
      // 3. the error keeps the same sign and never crosses zero: a bias (mis-learned drift, wrong
      //    latency/clock estimate) that the proportional loop settles into instead of removing
      const sgn = e > 0 ? 1 : -1;
      if (ae < o.biasErrSec) { w.sign = 0; w.signSince = 0; }
      else if (sgn !== w.sign) { w.sign = sgn; w.signSince = now; }
      else if (now - w.signSince > (Math.abs(this.driftComp) > o.suspectDriftComp ? o.biasMsDrift : o.biasMs)) return this._reanchor("one-sided");
      return false;
    }

    _status(mode, err, detail) {
      this.playMode = mode;
      this.lastErr = mode === "playing" && Number.isFinite(err) ? err : null;
      this.onStatus({
        mode, err, detail,
        sampleLagMs: mode === "playing" ? this.sampleLagMs : null,
        sampleSpanMs: mode === "playing" ? this.sampleSpanMs : null,
        file: this.state && this.state.file,
        offsetMs: this.clock.offset, rttMs: this.clock.rtt, uncMs: this.clock.uncMs, skewPpm: this.clock.skewPpm,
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
    // Decoded buffers use scheduled AudioParam rate changes, not AVFoundation's
    // native element rate-change path. Keep small jitter in a deadband; converge
    // faster on real disturbances, and cap learned drift and pitch excursions.
    iosWebAudio: {
      errEmaAlpha: 0.65, slowHorizonSec: 8, fastHorizonSec: 3,
      slowErrSec: 0.010, fastErrSec: 0.040,
      rateEnterSec: 0.010, rateExitSec: 0.004, minRateIntervalMs: 0, rateQuantum: 0.0002,
      correctionHorizonSec: 5, maxRateStep: 0.006, maxRateStepSmall: 0.001,
      maxRateDelta: 0.006, maxRateDeltaBig: 0.012, maxRateDeltaHuge: 0.015,
      bigErrSec: 0.025, hugeErrSec: 0.060, hardSeekSec: 0.100,
      driftGain: 0.008, maxDriftComp: 0.0015, disconnectGraceMs: 30000,
    },
    ios: {
      errEmaAlpha: 1, slowHorizonSec: 15, fastHorizonSec: 15, maxRateStepSmall: 0.02,
      rateEnterSec: 0.030, rateExitSec: 0.010, minRateIntervalMs: 15000, rateQuantum: 0.0003,
      correctionHorizonSec: 15,           // = minRateIntervalMs: one rate change removes the whole error
      maxRateDelta: 0.004, maxRateDeltaBig: 0.008, maxRateDeltaHuge: 0.015, bigErrSec: 0.06, hugeErrSec: 0.1,
      hardSeekSec: 0.15, driftGain: 0,    // no steady-state drift learning: it would mean constant rate changes
      disconnectGraceMs: 30000,
    },
  };

  const api = { build: "0.7.19", PhoneSyncClient, ClockSync, DEFAULTS, PROFILES, median, encodePath, readAudioBytes };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PhoneSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
