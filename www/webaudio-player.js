/*
 * WebAudioPlayer: an <audio>-element look-alike that plays through Web Audio,
 * so the sync engine can drive it unchanged (src, load, readyState, duration,
 * paused, seeking, play(), pause(), currentTime, playbackRate).
 *
 * Why: with an <audio> element, Chrome's currentTime is its own estimate and
 * playbackRate goes through Chrome's pitch-preserving stretcher (WSOLA), whose
 * timing is non-linear.  Here every sample we schedule is known, so
 *   audible position = position of the sample at the speaker right now
 * is computed from our own schedule plus AudioContext.getOutputTimestamp()
 * (fallback: currentTime - outputLatency - baseLatency).
 *
 * Staying alive with the screen off (Android Chrome): Web Audio alone is not
 * "media playback" to Android, so the page is backgrounded and the sound stops.  A
 * playing <audio> element is.  Two routes (opts.route), both need unlock() inside a tap:
 *   "keepalive" (default): sound goes straight to ctx.destination (exact latency from
 *       getOutputTimestamp); a 10 s inaudible (+-1 LSB) WAV loops in the element purely so
 *       Chrome sees media playback / shows the media notification.
 *   "stream": sound goes ctx -> MediaStreamAudioDestinationNode -> element.srcObject, i.e.
 *       the element IS the output.  Chrome's MediaStream renderer adds its own buffer and
 *       sink that getOutputTimestamp() does not see; we add `streamExtraSec` (estimate).
 *
 * Memory: only the current track is decoded.  The next announced track is kept as
 * compressed bytes and decoded `predecodeLeadSec` before the current one ends (or on
 * demand), and the old PCM is dropped at the switch.  (~90 MB per decoded 4-minute stereo track.)
 *
 * No dependencies.  Exposes globalThis.WebAudioPlayer (browser) / module.exports (Node).
 */
(function (root) {
  "use strict";

  // 10 s, 8 kHz, mono, 16-bit, samples alternate +amp/-amp (a 4 kHz tone).  Default amp 12 = -68.7 dBFS: below anything you can
  // hear on a phone, but above Chrome's "silence" threshold for deciding a page is playing audio (about -72 dBFS; the
  // old +-1 LSB = -90 dBFS counted as silence, so the page lost its throttling exemption between songs).
  function keepaliveWavUrl(level) {
    const amp = Math.max(1, Math.min(200, level || 12));
    const n = 80000, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i & 1 ? -amp : amp, true);
    return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
  }

  class WebAudioPlayer {
    constructor(opts) {
      opts = opts || {};
      this.ctx = opts.ctx;                       // an AudioContext (create it in a tap)
      this.el = opts.el || null;                 // the <audio> element used for keepalive / stream output
      this.route = opts.route || "keepalive";
      this.preferReportedLatency = opts.preferReportedLatency === true;
      this.keepaliveLevel = opts.keepaliveLevel == null ? 12 : opts.keepaliveLevel;
      this.streamExtraSec = (opts.streamExtraMs == null ? 40 : opts.streamExtraMs) / 1000;
      this.fetch = opts.fetch || ((u, init) => root.fetch(u, init));
      this.perfNow = opts.now || (() => performance.now());
      this.onFatal = opts.onFatal || null;       // decode / memory failure: caller should fall back to <audio>
      this.onReady = opts.onReady || null;       // a track finished decoding (the engine wakes up at once: timers are throttled with the screen off)
      this.onRecover = opts.onRecover || null;   // the context is running again after an interruption
      this.startLeadSec = opts.startLeadSec == null ? 0.03 : opts.startLeadSec; // schedule this far ahead of the render clock
      this.fadeSec = opts.fadeSec == null ? 0.006 : opts.fadeSec;               // crossfade on seeks (no clicks)
      this.predecodeLeadSec = opts.predecodeLeadSec == null ? 25 : opts.predecodeLeadSec;
      this.immediatePredecodedHandoff = opts.immediatePredecodedHandoff === true;
      this.engineName = "webaudio";
      this.exactSeek = true;                     // seeks land where asked: the engine needs no seek lead
      this.preservesPitch = false;               // resampling: rate changes are exact and linear
      this._src = ""; this.currentSrc = "";
      this.readyState = 0; this.duration = NaN; this.paused = true; this.seeking = false;
      this._rate = 1;
      this._buf = null; this._node = null; this._gain = null; this._out = null;
      this._segs = [];                           // [{t: graph time, pos: track s, rate}] - what plays when
      this._bytes = new Map();                   // url -> Promise<ArrayBuffer>  (compressed; current + next only)
      this._next = null;                         // {url, p: Promise<AudioBuffer>} pre-decoded next track
      this._hist = { ts: [], fb: [] };            // output-latency reads, one history per source: never mixed in one median (0.6.7)
      this._lastRead = { ts: -1e9, fb: -1e9 }; this._lastTs = null;
      this.lockClaim = opts.lockClaim === true;   // 0.6.8: OFF by default (?lock=1 turns it on); 0.6.7 had it on, which could keep a wrong first reading
      this._verified = null; this._claimLat = null; this.audibleLatency = null;
      this._ring = []; this._micHold = null; this._routeAt = 0;      // 0.6.11: recent claims (for the "claim before the mic opened") and the mic-open hold.  0.6.13: _routeAt = last real output change
      this._lock = null; this.lockedMs = null; this.rawMs = null; this.lockIgnored = 0; this.latEvents = [];
      this._devSince = 0; this._devLogged = false; this._lowSince = 0;
      this.getStored = opts.getStored || null;    // () => seconds | null | undefined(not known yet): the delay stored for this speaker (0.6.7)
      this.onLocked = opts.onLocked || null;      // (seconds) a fresh stable reading was locked: the page stores it per speaker
      this._srcActive = null; this._switchSince = 0;
      this._storedTried = false; this._firstRead = null; this.storedMs = null; this.lockSrc = null;
      this.clockPath = "none";
      this.stalls = 0; this.resumes = 0; this.decodeFails = 0;
      this.ctxJumps = 0; this.latSteps = 0; this._chk = null; this._latStepN = 0; this._latStep = false; this._lastLatRead = -1e9;
      this.jumpWindowSec = opts.jumpWindowSec == null ? 0.6 : opts.jumpWindowSec;
      this._fetchTimeoutMs = opts.fetchTimeoutMs == null ? 30000 : opts.fetchTimeoutMs;
      this._decodeTimeoutMs = opts.decodeTimeoutMs == null ? 20000 : opts.decodeTimeoutMs;
      this._fetchControllers = new Map();
      this._gen = 0; this._wasStalled = false; this._elWanted = false; this._lastRecover = 0;
    }

    // ---- diagnostics -------------------------------------------------------
    get outputLatency() { const c = this.ctx; return c && typeof c.outputLatency === "number" ? c.outputLatency : null; }
    get baseLatency() { const c = this.ctx; return c && typeof c.baseLatency === "number" ? c.baseLatency : null; }
    // Bracket the render clock read with the same monotonic clock used by the
    // show. Project the output timestamp to that instant, even if the browser
    // advances a render block during the subsequent timestamp getter.
    _clockSample(withTimestamp = true) {
      const c = this.ctx, before = this.perfNow(), ct = c.currentTime, after = this.perfNow();
      const at = (before + after) / 2;
      let ts = null, tsLat = null;
      if (withTimestamp) try {
        if (typeof c.getOutputTimestamp === "function") {
          const t = c.getOutputTimestamp();
          if (t && t.contextTime > 0 && t.performanceTime > 0) {
            const d = ct - (t.contextTime + (at - t.performanceTime) / 1000);
            if (d > -0.05 && d < 1.5) { ts = {contextTime:t.contextTime,performanceTime:t.performanceTime}; tsLat = d; }
          }
        }
      } catch (_) {}
      return {ct,at,span:after-before,ts,tsLat,out:this.outputLatency,base:this.baseLatency};
    }
    // Paired diagnostics use the very sample consumed by the estimator.
    // A separate live probe is explicitly labeled (different clock phase).
    latProbe() {
      const c = this.ctx, r = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
      const live = this._clockSample(), p = this._latSample;
      return { state: c.state, outMs: r((p ? p.out : live.out) == null ? null : (p ? p.out : live.out) * 1000), baseMs: r((p ? p.base : live.base) == null ? null : (p ? p.base : live.base) * 1000),
        pairedAgeMs: p ? r(live.at - p.at) : null, pairedSpanMs: p ? r(p.span) : null,
        liveTsMs: r(live.tsLat == null ? null : live.tsLat * 1000),
        tsMs: r(p && p.tsLat != null ? p.tsLat * 1000 : null), rawMs: r(this.rawMs), claimMs: r(this.audibleLatency == null ? null : this.audibleLatency * 1000), browserClaimMs: r(this._claimLat == null ? null : this._claimLat * 1000), mode: this.mode, verMs: r(this.verifiedMs), lockMs: r(this.lockedMs), storedMs: r(this.storedMs), lockSrc: this.lockSrc, path: this.clockPath,
        ignored: this.lockIgnored, claimIgnored: this.claimIgnored, latSteps: this.latSteps, ctxJumps: this.ctxJumps, stalls: this.stalls, resumes: this.resumes };
    }
    drainLatEvents() { const e = this.latEvents; this.latEvents = []; return e; }
    _latEvent(text) { this.latEvents.push(text); if (this.latEvents.length > 100) this.latEvents.shift(); }
    // Forget the settled latency (a real output change: device event, context interrupted, new session) and measure again.
    releaseLock(why) {
      if (why && /clock jump|interrupted and resumed/.test(why)) this.noteDisturbance(why);                       // 0.6.11: not a route change: samples are distrusted for 3 s, the smoothed claim is kept
      else if (why && /device changed|Reset Bluetooth|speaker looks disconnected/.test(why)) this.noteRouteChange(why);   // a real route change: the claim ring and the smoothed claim start afresh
      if (this._lock && why) this._latEvent("claim lock released (" + why + "), measuring again"); if (why) this._storedTried = true;   // after a real change the stored value is not reused
      this._lock = null; this.lockedMs = null; this.lockSrc = null; this._devSince = 0; this._devLogged = false; this._lowSince = 0; this._resetLat(); }
    _resetLat() { this._hist = { ts: [], fb: [] }; this._latStepN = 0; }
    diag() {
      return { route: this.route, ctxState: this.ctx.state, streamExtraMs: this.route === "stream" ? Math.round(this.streamExtraSec * 1000) : 0,
        stalls: this.stalls, resumes: this.resumes, ctxJumps: this.ctxJumps, latSteps: this.latSteps };
    }

    // ---- self-checks (called every engine tick) ---------------------------------------------------
    // Returns a reason string if something is inconsistent, so the engine can re-anchor cleanly:
    //  "ctx-jump":      the context clock and performance.now() disagree by more than a render
    //                   buffer over >= 0.6 s while the context is running (clock discontinuity, or the
    //                   render thread stalled without the state changing)
    //  "latency-step":  the measured output latency moved by >30 ms and stayed (route change, device
    //                   switch, timestamp path change); the old estimate is dropped
    health() {
      const c = this.ctx;
      if (c.state !== "running" || this.paused) { this._chk = null; }
      else {
        const ct = c.currentTime, pt = this.perfNow();
        if (!this._chk) this._chk = { ct, pt };
        else {
          const dperf = (pt - this._chk.pt) / 1000;
          if (dperf >= this.jumpWindowSec) {
            const dev = (ct - this._chk.ct) - dperf;
            this._chk = { ct, pt };
            if (Math.abs(dev) > Math.max(0.08, 3 * (this.baseLatency || 0))) { this.ctxJumps++; this.releaseLock("audio clock jump"); this.lastJumpMs = Math.round(dev * 1000); return "ctx-jump"; }
          }
        }
      }
      if (this._latStep) { this._latStep = false; if (this._verified == null) return "latency-step"; }
      return null;
    }
    // Engine-initiated clean restart of our measurements; the engine follows with a seek, which
    // rebuilds the source node and the position schedule.
    reanchor() { this._chk = null; this._resetLat(); }   // a held lock survives: it is only released by a real output change

    // ---- lifecycle: call unlock() inside a tap, shutdown() when the listener stops ----------
    unlock() {
      const c = this.ctx, el = this.el;
      this._elWanted = !!el;
      this.releaseLock(null); this._storedTried = false; this._firstRead = null;   // a new listening session starts from the stored value for this speaker, or measures afresh
      try { c.resume(); } catch (e) {}
      if (!c.onstatechange && "onstatechange" in c) c.onstatechange = () => this._onCtxState();
      if (el) {
        if (this.route === "stream" && typeof c.createMediaStreamDestination === "function") {
          this._dest = this._dest || c.createMediaStreamDestination();
          this._out = this._dest;
          el.srcObject = this._dest.stream;
          el.loop = false;
        } else {
          this.route = "keepalive";
          this._out = null;                     // ctx.destination
          if (!this._wav) this._wav = keepaliveWavUrl(this.keepaliveLevel);
          el.srcObject = null; el.src = this._wav; el.loop = true;
        }
        if (!el._wapBound) {
          el._wapBound = true;
          // Another app took audio focus, or the system paused us: try to take it back (see recover()).
          const ev = () => { if (this._elWanted) this._onCtxState(); };
          el.addEventListener("pause", ev); el.addEventListener("play", ev); el.addEventListener("playing", ev);
        }
        this._startGraphKeepalive();
        const p = el.play();
        return p && p.then ? p.catch(() => {}) : Promise.resolve();
      }
      this._startGraphKeepalive();
      return Promise.resolve();
    }
    // 0.6.7: the same inaudible tone (-68.7 dBFS by default) also runs inside the Web Audio graph into the output the show uses, so the
    // context's own output is never silent between songs (Chrome may otherwise close and reopen a Bluetooth stream, with another delay).
    _startGraphKeepalive() {
      try {
        const c = this.ctx; if (this._kaNode || this.keepaliveLevel <= 0 || typeof c.createBuffer !== "function") return;
        const sr = c.sampleRate || 48000, n = Math.max(2, Math.round(sr / 4000) * 2 * 200), buf = c.createBuffer(1, n, sr), d = buf.getChannelData(0);
        const amp = Math.max(1, Math.min(200, this.keepaliveLevel)) / 32768;
        for (let i = 0; i < n; i++) d[i] = i & 1 ? -amp : amp;   // a 4 kHz-ish tone at the same level as the element's keep-alive
        const src = c.createBufferSource(); src._ka = true; src.buffer = buf; src.loop = true;
        src.connect(this._out || c.destination); src.start(); this._kaNode = src;
      } catch (e) { this._kaNode = null; }
    }
    _stopGraphKeepalive() { try { if (this._kaNode) this._kaNode.stop(); } catch (e) {} this._kaNode = null; }
    shutdown() {
      ++this._gen; // outstanding fetch/decode completions must not revive a stopped player
      for (const k of [...this._bytes.keys()]) this._discardBytes(k);
      this._src = ""; this.currentSrc = ""; this.readyState = 0; this.duration = NaN;
      this._latSample = null;
      this.error = null; this.decodeFails = 0; this._loadStage = "idle";
      this._elWanted = false; this._stopGraphKeepalive();
      this._stopNode(this.ctx.currentTime); this._segs = [];
      this.paused = true;
      const el = this.el;
      if (el) { try { el.pause(); el.removeAttribute("src"); el.srcObject = null; el.loop = false; el.load && el.load(); } catch (e) {} }
      this._buf = null; this._next = null; this._ahead = null; this._prefetchProgress = null; this._bytes.clear();
      try { this.ctx.suspend(); } catch (e) {}
    }
    release() { this.shutdown(); try { this.ctx.close(); } catch (e) {} }

    // Legacy WebKit can leave its render clock unhealthy after microphone capture.
    // Accept only an already running replacement context. Retain the player object,
    // decoded PCM, next-track cache, keepalive element and session timing.
    replacePlaybackContext(next) {
      const old = this.ctx;
      if (!next || next === old || next.state !== "running" || this.route !== "keepalive" || !this._buf || this.readyState < 4) return false;
      this._stopNode(old.currentTime);
      this._stopGraphKeepalive();
      try { old.onstatechange = null; } catch (_) {}
      this.ctx = next;
      this.paused = true; this._pausedAt = 0; this._segs = []; this._rate = 1;
      this._out = null; this._dest = null;
      this._chk = null; this._lastTs = null; this._latSample = null; this._lastRecover = 0; this._wasStalled = false;
      this._lastRead = { ts: -1e9, fb: -1e9 }; this._srcActive = null; this._switchSince = 0;
      this._ring.length = 0; this._rc = null; this._micHold = null; this._latStep = false; this._latRecheck = null;
      this._claimLat = null; this.audibleLatency = this._verified;
      this.releaseLock(null); this._storedTried = true;
      this.clockPath = "none";
      if ("onstatechange" in next) next.onstatechange = () => this._onCtxState();
      this._startGraphKeepalive();
      try { const p = old.close(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
      this._latEvent("legacy Safari: replaced audio context after microphone capture; retained decoded audio and timing");
      // The sync engine sees paused=true and seeks to the LIVE show position before playing.
      return true;
    }

    get stalled() {
      return this.ctx.state !== "running" || !!(this._elWanted && this.el && this.el.paused);
    }
    _onCtxState() {
      if (this.stalled) { if (!this._wasStalled) { this._wasStalled = true; this.stalls++; } return; }
      if (this._wasStalled) {
        this._wasStalled = false; this.resumes++;
        this.releaseLock("audio context interrupted and resumed");   // latency may have changed (device switch)
        if (this.onRecover) this.onRecover();
      }
    }
    // Ask the browser to run again.  Throttled; safe to call every tick.
    recover() {
      const t = this.perfNow();
      if (t - this._lastRecover < 1500) return;
      this._lastRecover = t; this.noteDisturbance("resume / page back in view");
      try { if (this.ctx.state !== "running") { const p = this.ctx.resume(); if (p && p.catch) p.catch(() => {}); } } catch (e) {}
      try { if (this._elWanted && this.el && this.el.paused) { const p = this.el.play(); if (p && p.catch) p.catch(() => {}); } } catch (e) {}
    }

    // Graph (context) time of the sample reaching the speaker right now.
    //  0.6.7: (1) the audible time comes from the last VALID getOutputTimestamp (contextTime + (now - performanceTime)); when the current
    //  read is invalid the previous valid one is extrapolated for up to 10 s before falling back to outputLatency + baseLatency.
    //  (2) The two sources keep separate histories (never one median over both).  (3) On a Bluetooth-sized delay (>= 90 ms) the first
    //  stable reading (15 reads within 40 ms) is LOCKED for the session: later jumps of more than 30 ms (Chrome re-reporting a different value mid-session
    //  or after a song gap) are logged and ignored (small drift still refines the value), because the engine measures its own error with this number and cannot see it being
    //  wrong.  The lock is released by a real output change: device change (page), context interrupted and resumed, audio clock jump,
    //  the reading staying below 90 ms for 4 s (the speaker was disconnected), or a new listening session.
    // 0.6.9: ONE effective compensation controller (here, not page timers).  Two modes:
    //   automatic  - no verified value: the applied output latency is the browser's best estimate (_followCtxTime: median / timestamps), as before.
    //   calibrated - a verified TOTAL exists (setVerifiedMs): the applied latency IS that total, whatever Chrome's claim does afterwards.
    //                Total compensation = applied latency + the engine's user offset (a small by-ear change on top, relative to the verified total).
    // The browser's claim keeps being measured in both modes (claimLatency / claimMs, for the log and for claim-change events), but in calibrated
    // mode it cannot move the music.  Only a real route change or a user action leaves calibrated mode (releaseVerified).
    get mode() { return this._verified != null ? "calibrated" : "automatic"; }
    get verifiedMs() { return this._verified == null ? null : this._verified * 1000; }
    setVerifiedMs(ms, why) {
      if (ms == null || !isFinite(ms)) return this.releaseVerified(why || "cleared");
      this._verified = ms / 1000; this.audibleLatency = this._verified;
      this._latEvent("calibrated mode: applied output latency held at the verified total " + Math.round(ms) + " ms (" + (why || "verified") + "); browser claim now " + (this._claimLat == null ? "?" : Math.round(this._claimLat * 1000)) + " ms");
    }
    releaseVerified(why) {
      if (this._verified == null) return;
      this._latEvent("calibrated mode left (" + (why || "released") + "): back to automatic, applied latency follows the browser claim");
      this._verified = null; this.audibleLatency = this._claimLat; this._resetLat();
    }
    get claimLatency() { return this._claimLat; }                // what Chrome says now (median); NOT necessarily what is applied
    // 0.6.11: Chrome's claim while a microphone is open is call-mode nonsense on Bluetooth (8 ms on a 300 ms link, measured on Android 10 / Chrome 158).
    // Auto-sync therefore (1) asks for the last STABLE claim seen during normal playback (preMicClaim: median of the recent reads, only if they agree),
    // (2) holds the applied latency at that value while the microphone is open (holdForMic) and does not feed the call-mode readings into the history,
    // and (3) starts the claim history afresh when the microphone is closed (releaseMic).  In calibrated mode the verified total is held anyway.
    preMicClaim(windowMs) {
      const now = this.perfNow(), w = windowMs || 20000, since = this._routeAt || 0;
      const xs = this._ring.filter((r) => r.t >= since && now - r.t <= w).map((r) => r.ms);   // 0.6.13: never mix reads from two outputs
      if (xs.length < 8) return null;
      const s = xs.slice().sort((a, b) => a - b), range = s[s.length - 1] - s[0], ms = s[s.length >> 1];
      return { ms: Math.round(ms * 10) / 10, n: xs.length, rangeMs: Math.round(range * 10) / 10, ageMs: Math.round(now - this._ring[this._ring.length - 1].t), stable: range < 40, src: "playback", sinceRouteMs: since ? Math.round(now - since) : null };
    }
    holdForMic(on) {
      if (on) {
        if (this._micHold) return this._micHold;
        const pre = this.preMicClaim(); this._micHold = { pre, claim: pre ? pre.ms / 1000 : this._claimLat, at: this.perfNow() };
        this._latEvent("microphone opening: applied latency held at " + (this._micHold.claim == null ? "?" : Math.round(this._micHold.claim * 1000)) + " ms (the claim before the mic" + (pre ? ", " + pre.n + " reads, range " + pre.rangeMs + " ms" : ", no stable reading") + "); Chrome's call-mode readings are ignored");
        return this._micHold;
      }
      if (!this._micHold) return null;
      this._latEvent("microphone closed: claim history restarted, applied latency follows the browser again" + (this._verified != null ? " (verified total " + Math.round(this._verified * 1000) + " ms was held throughout)" : ""));
      this._micHold = null; this._latRecheck = null; this._ring.length = 0; this._resetLat(); this.noteDisturbance("microphone closed (the link may still be switching back from call mode)"); return null;
    }

    // 0.6.11: a ROBUST claim for automatic mode.  Bill's Bluetooth log (Android 10 / Chrome 158): outputLatency flickers 281 <-> 310 ms every ~2 s (median ~309),
    // reads 21 ms for one sample right after the page came back, and 'browser claim changed 305->339' once.  The old 15-read median (about 2-3 s) followed every
    // flicker and moved the music.  Now:
    //  - the claim is the median of the last 25 s of reads (one read per ~100 ms); it survives song gaps (the held value starts the next song);
    //  - a large downward outlier (> 60 ms and > 50% of recent median) is ignored unless it persists; small fluctuations across 100 ms are valid;
    //  - for 3 s after a resume / visibility change / audio clock jump / device change every read is IGNORED (logged);
    //  - a step is FOLLOWED (re-anchor and seek) only if the last 6 s median differs from the held claim by > 30 ms for 10 s in a row.
    // 0.6.13: a REAL output change (Bluetooth on/off, devicechange, Reset Bluetooth).  The 20 s claim ring and the 25 s smoother must not mix two outputs:
    // Bill's 0.6.12 Step 1 failed after he turned Bluetooth off and tapped, because preMicClaim was still the Bluetooth median.
    noteRouteChange(why) {
      const now = this.perfNow();
      this._routeAt = now; this._ring.length = 0; this._rc = null; this._latRecheck = null;
      this._latEvent("output changed (" + (why || "device change") + "): claim history started afresh (reads from the previous output are dropped)");
      this.noteDisturbance(why || "output changed");
    }
    get lastRouteChangeAt() { return this._routeAt || 0; }
    noteDisturbance(why) {
      const R = this._rcState(), now = this.perfNow();
      R.quarantineUntil = now + 3000; R.qWhy = why || "a disturbance";
      this._latEvent("claim reads distrusted for 3 s (" + R.qWhy + "); held claim " + (R.held == null ? "none yet" : Math.round(R.held * 1000) + " ms"));
    }
    _rcState() { return this._rc || (this._rc = { s: [], held: null, srcKey: null, quarantineUntil: 0, qWhy: "", qIgnored: 0, lowSince: 0, stepSince: 0, lastAdd: -1e9, lowLog: -1e9 }); }
    // 0.6.12: the smoothed claim once it can be trusted for recognising a speaker: not in the 3 s distrust window, >= 8 s of reads in the window
    // (so a 142 <-> 170 flicker is already its median).  Runs in calibrated mode too (the claim is still read, only not applied).
    stableClaim() {
      const R = this._rc; if (!R || R.held == null || !R.s.length) return null;
      const now = this.perfNow(); if (now < R.quarantineUntil) return null;
      const span = now - R.s[0].t; if (span < 8000 || R.s.length < 40) return null;
      return { ms: R.held * 1000, spanMs: span, n: R.s.length, src: R.srcKey };
    }
    // 0.6.12 (review): a FRESH reading of the claim, e.g. right after Auto-sync closed the microphone: the median of the reads in the last winMs that
    // came after the distrust window (never the held long-window value).  Large downward outliers are reported as low.
    freshClaim(winMs) {
      const R = this._rc; if (!R) return null; const now = this.perfNow(); if (now < R.quarantineUntil) return null;
      if (R.lowSince && now - R.lowSince > 1500 && R.lastRaw != null) return { ms: R.lastRaw, n: 1, low: true };
      const from = Math.max(now - (winMs || 3000), R.quarantineUntil), v = R.s.filter((x) => x.t >= from).map((x) => x.v).sort((a, b) => a - b);
      if (v.length < 10) return null;
      return { ms: v[v.length >> 1], n: v.length, rangeMs: v[v.length - 1] - v[0] };
    }
    get claimIgnored() { return this._claimIgnored || 0; }
    // iOS opt-in: discard stale history but hold the previous estimate while fresh, running-context readings settle.
    recheckOutputLatency(why) {
      const now = this.perfNow(), extra = this._out && this._out === this._dest ? this.streamExtraSec : 0;
      const hold = Number.isFinite(this._claimLat) ? Math.max(0, this._claimLat - extra) : null;
      this.releaseLock(null); this._storedTried = true; this._ring.length = 0; this._rc = null;
      this._lastTs = null; this._srcActive = null; this._switchSince = 0; this._routeAt = now;
      this._latRecheck = { reason: why || "requested", samples: [], src: null, hold, lastAt: -Infinity, at: now };
      this.lastLatencyRecheck = this._latRecheck.reason;
      this._latEvent("iOS automatic latency recheck: " + this.lastLatencyRecheck);
    }
    _recheckedClaim(lat, src, now) {
      const q = this._latRecheck;
      if (this.ctx.state !== "running" || !Number.isFinite(lat) || lat < 0 || lat > 2) return q.hold ?? 0;
      if (q.src !== src) { q.src = src; q.samples = []; q.lastAt = -Infinity; }
      if (q.hold == null) q.hold = lat; // provisional only, no old route estimate on a fresh page
      if (now - q.lastAt >= 90) { q.samples.push({t:now,v:lat*1000}); q.lastAt = now; }
      q.samples = q.samples.filter(x => now - x.t <= 4000);
      if (q.samples.length < 8 || now - q.samples[0].t < 1500) return q.hold;
      const xs = q.samples.map(x => x.v).sort((a,b)=>a-b);
      if (xs[Math.floor(xs.length*.9)] - xs[Math.floor(xs.length*.1)] > 80) return q.hold;
      const m = xs[xs.length >> 1] / 1000, R = this._rcState();
      R.s = q.samples.slice(); R.srcKey = src; R.held = m; R.lastAdd = now; R.lastRaw = lat*1000;
      this._latRecheck = null;
      if (Math.abs(m - q.hold) > .03 && this._verified == null && !this.experimentalZeroLatency) { this._latStep = true; this.latSteps++; }
      this._latEvent("iOS latency recheck settled (" + q.reason + "): " + Math.round(m*1000) + " ms; browser estimate, not acoustic measurement");
      return m;
    }
    _robustClaim(lat, src, now) {
      if (this._latRecheck) return this._recheckedClaim(lat, src, now);
      const R = this._rcState(), ms = lat * 1000; R.lastRaw = ms; const med = (a) => { const q = a.slice().sort((x, y) => x - y); return q[q.length >> 1]; };
      if (R.srcKey !== src) { R.s = []; R.srcKey = src; R.stepSince = 0; R.held = null; R.lowSince = 0; }               // the two sources never share one window
      if (now < R.quarantineUntil) { R.qIgnored++; this._claimIgnored = (this._claimIgnored || 0) + 1; return R.held != null ? R.held : lat; }
      if (R.qIgnored) { this._latEvent("ignored " + R.qIgnored + " claim reads in the 3 s after " + R.qWhy + " (last one " + Math.round(ms) + " ms)"); R.qIgnored = 0; }
      R.s = R.s.filter((x) => now - x.t <= 25000);
      const cur = R.s.length >= 5 ? med(R.s.map((x) => x.v)) : (R.held != null ? R.held * 1000 : null);
      if (cur != null && cur - ms > 60 && ms < cur * 0.5) {
        this._claimIgnored = (this._claimIgnored || 0) + 1;
        if (!R.lowSince) R.lowSince = now;
        if (now - R.lowSince < 10000) {
          if (now - R.lowLog > 4000) { R.lowLog = now; this._latEvent("ignored a claim read of " + Math.round(ms) + " ms: large downward outlier (recent median ~" + Math.round(cur) + " ms; physical route unknown)"); }
          return R.held != null ? R.held : lat;
        }
        this._latEvent("large downward change persisted for 10 s: measuring the claim afresh");
        R.s = []; R.held = null; R.lowSince = 0;
      } else R.lowSince = 0;
      if (!R.s.length || now - R.lastAdd >= 90) { R.s.push({ t: now, v: ms }); R.lastAdd = now; }
      const n = R.s.length, vals = R.s.map((x) => x.v);
      const win = (n >= 8 && now - R.s[0].t >= 1500) ? med(vals) : (R.held != null ? R.held * 1000 : med(vals));
      // the reported claim follows the 25 s median only while that stays within 30 ms of it (slow drift); a bigger move waits for the step rule below
      const young = now - R.s[0].t < 12000;                       // warm-up: the first 12 s of a window follow the median freely (the browser's first reads are often not its final claim)
      let m = young || R.held == null || Math.abs(win - R.held * 1000) <= 30 ? win : R.held * 1000;
      const fast = R.s.filter((x) => now - x.t <= 6000);
      if (!young && n >= 20 && fast.length >= 15 && Math.abs(med(fast.map((x) => x.v)) - m) > 30) {
        if (!R.stepSince) R.stepSince = now;
        else if (now - R.stepSince >= 10000) {
          const to = med(fast.map((x) => x.v)); this.latSteps++;
          if (this._verified != null) this._latEvent("browser claim changed " + Math.round(m) + " -> " + Math.round(to) + " ms and stayed there for 10 s: HELD by verified total " + Math.round(this._verified * 1000) + " ms (nothing moved)");
          else { this._latStep = true; this._latEvent("browser claim changed " + Math.round(m) + " -> " + Math.round(to) + " ms and stayed there for 10 s: FOLLOWED (automatic mode; re-anchor and seek)"); }
          R.s = fast.slice(); m = to; R.stepSince = 0;
        }
      } else R.stepSince = 0;
      R.held = m / 1000;
      return R.held;
    }
    audibleCtxTime() {
      const sample = this._clockSample(!this._micHold), ct = sample.ct;
      this.positionSampleAt = sample.at; this.positionSampleSpanMs = sample.span;
      if (this._micHold) {   // microphone open: never use the browser's claim
        const lat = this._verified != null ? this._verified : (this._micHold.claim != null ? this._micHold.claim : (this._claimLat || 0));
        this.claimAt = sample.at; this.audibleLatency = lat; if (!this.clockPath.endsWith("+micheld")) this.clockPath += "+micheld"; return ct - lat;
      }
      this._followCtxTime(sample);                                 // same render-clock read as the returned position
      if (this._claimLat != null) { const t = this.perfNow(), l = this._ring[this._ring.length - 1]; if (!l || t - l.t >= 150) { this._ring.push({ t, ms: this._claimLat * 1000 }); if (this._ring.length > 400) this._ring.shift(); } }
      this.audibleLatency = this._verified != null ? this._verified : this.experimentalZeroLatency ? 0 : this._claimLat;
      if (this._verified != null) this.clockPath += "+verified";
      else if(this.experimentalZeroLatency)this.clockPath += "+phone-zero";
      return ct - this.audibleLatency;
    }

    setExperimentalLatencySource(reported) {
      this.preferReportedLatency=!!reported; this._latRecheck=null; this.releaseLock(null); this._rc=null; this._ring.length=0; this._lastTs=null; this._srcActive=null; this._switchSince=0; this._storedTried=true;
      // A newly selected estimator must never inherit the old output’s held claim.
      this._claimLat=this.experimentalZeroLatency?0:null; this.audibleLatency=this._verified!=null?this._verified:this._claimLat;
      this._latSample=null; this.rawMs=null; this._lastRead={ts:-1e9,fb:-1e9}; this._latStep=false; this.clockPath="none";
      this._latEvent("experimental Safari estimator: "+(reported?"outputLatency + baseLatency":"outputTimestamp (original)"));
    }
    _followCtxTime(sample = this._clockSample()) {
      const ct = sample.ct, nowP = sample.at; this.claimAt = nowP; this._latSample = sample;
      let lat = null, src = "ts";
      const fromTs = (t) => { const l = ct - (t.contextTime + (nowP - t.performanceTime) / 1000); return l > -0.05 && l < 1.5 ? l : null; };   // nonsense (e.g. after long silence on old Android Chrome) -> null
      // Android Firefox field log: timestamp projected to zero while outputLatency was 285.9 ms.
      // Prefer its finite reported output delay; preserve the timestamp in diagnostics, and fall back if unavailable.
      const reported = Number.isFinite(sample.out) && sample.out >= 0 && sample.out < 1.5;
      if (this.preferReportedLatency && reported) { this._lastTs = null; }
      else if (sample.ts) {
        lat = sample.tsLat;
        this._lastTs = Object.assign({perf:nowP},sample.ts);
        this.clockPath = "outputTimestamp";
      }
      if (lat === null && this._lastTs && nowP - this._lastTs.perf < 10000) { lat = fromTs(this._lastTs); if (lat !== null) this.clockPath = "outputTimestamp(last valid)"; }
      if (lat === null) {
        src = "fb";
        lat = (sample.out || 0) + (sample.base || 0);
        this.clockPath = this.outputLatency != null ? "outputLatency" : (this.baseLatency != null ? "baseLatency" : "ctxTime");
      }
      this.rawMs = lat * 1000;
      // Explicit iPhone speaker selection overrides even a stale Safari outputLatency.
      // Preserve raw diagnostics, but do not feed the old output into the claim history.
      if(this.experimentalZeroLatency){this._claimLat=this._latRecheck?this._recheckedClaim(0,"ts",nowP):0;return ct-this._claimLat;}
      // Source switch (timestamp <-> outputLatency+baseLatency fallback): logged with its size; for 3 s the previous claim is kept so the
      // switch alone cannot move the music (the two sources can disagree by 100+ ms).  They never share a history.
      if (this._srcActive == null) this._srcActive = src;
      let holdPrev = false;
      if (src !== this._srcActive) {
        if (!this._switchSince) this._switchSince = nowP;
        if (nowP - this._switchSince < 3000) holdPrev = true;
        else { this._latEvent("latency source switched " + this._srcActive + " -> " + src + ": new reading " + Math.round(lat * 1000) + " ms vs claim " + Math.round((this._claimLat || 0) * 1000) + " ms (diff " + Math.round((lat - (this._claimLat || 0)) * 1000) + " ms)"); this._srcActive = src; this._switchSince = 0; }
      } else this._switchSince = 0;
      const extra = this._out && this._out === this._dest ? this.streamExtraSec : 0;   // stream route: the element's own sink is behind the context's device (estimate)
      if (this._lock) {
        const dv = lat - this._lock.lat;
        if (Math.abs(dv) > 0.03) {
          if (!this._devSince) { this._devSince = nowP; this._devLogged = false; }
          else if (!this._devLogged && nowP - this._devSince > 3000) { this._devLogged = true; this.lockIgnored++; this._latEvent("ignored a reported latency change: browser now says " + Math.round(lat * 1000) + " ms, keeping the locked " + Math.round(this._lock.lat * 1000) + " ms (" + this.clockPath + ")"); }
        } else if (this._devSince) { if (this._devLogged) this._latEvent("browser latency reading is back near the locked value"); this._devSince = 0; this._devLogged = false; }
        if (lat < 0.09) { if (!this._lowSince) this._lowSince = nowP; else if (nowP - this._lowSince > 4000) { this.releaseLock("reading below 90 ms for 4 s: the Bluetooth speaker looks disconnected"); return this._followCtxTime(sample); } } else this._lowSince = 0;
        if (Math.abs(dv) <= 0.03) {   // readings near the locked value keep refining it (clock/jitter tracking, as before); jumps never enter the median
          const h = this._hist[src]; h.push(lat); if (h.length > 15) h.shift();
          if (h.length >= 8) { const sorted = h.slice().sort((a, b) => a - b); this._lock.lat = sorted[sorted.length >> 1]; this.lockedMs = this._lock.lat * 1000; }
        }
        this._claimLat = this._lock.lat + extra; this.clockPath += "+locked" + (extra ? "+stream" : "");
        return ct - this._claimLat;
      }
      // 0.6.7: a speaker whose delay was locked in an earlier session starts from THAT value instead of this load's fresh claim
      // (Chrome's claim can differ from load to load).  Both numbers go to the log.
      if (this.lockClaim && !this._storedTried && lat >= 0.09) {
        if (this._firstRead == null) this._firstRead = nowP;
        let st = null; try { st = this.getStored ? this.getStored() : null; } catch (e) { st = null; }
        if (st === undefined && nowP - this._firstRead < 2500) st = undefined; else { this._storedTried = true; if (st === undefined) st = null; }
        if (st !== undefined && this._storedTried) {
          this._latEvent("session start: fresh claim " + Math.round(lat * 1000) + " ms (" + this.clockPath + "), stored for this speaker " + (st == null ? "none" : Math.round(st * 1000) + " ms"));
          if (st != null && st >= 0.09) {
            this._lock = { lat: st, stored: true }; this.lockedMs = st * 1000; this.storedMs = st * 1000; this.lockSrc = "stored"; this._devSince = 0; this._lowSince = 0; this._hist[src] = [];
            this._claimLat = st + extra; this.clockPath += "+stored" + (extra ? "+stream" : "");
            return ct - this._claimLat;
          }
        }
      }
      if (holdPrev && this._claimLat != null) {   // keep feeding the new source's own history, but do not use it yet
        const hh = this._hist[src]; hh.push(lat); if (hh.length > 15) hh.shift(); this._lastRead[src] = nowP;
        return ct - this._claimLat;
      }
      if (!this.lockClaim) { this._claimLat = this._robustClaim(lat, src, nowP) + extra; if (extra) this.clockPath += "+stream"; return ct - this._claimLat; }   // 0.6.11: automatic mode uses the robust long-window claim
      // The output latency is constant while a stream runs; a median over the last reads removes Chrome's timestamp bounce and the 128-frame steps.
      if (nowP - this._lastRead[src] > 3000) { this._hist[src] = []; this._latStepN = 0; }   // idle for a while (between songs, paused): measure afresh
      this._lastRead[src] = nowP;
      const h0 = this._hist[src];
      if (h0.length >= 8) {   // a step that persists = the device/route changed
        const m0 = h0.slice().sort((a, b) => a - b)[h0.length >> 1];
        if (Math.abs(lat - m0) > 0.03) {
          if (++this._latStepN >= 3) {
            this._hist[src] = h0.slice(-2); this._latStepN = 0; this.latSteps++;
            if (this._verified != null) this._latEvent("browser claim changed " + Math.round(m0 * 1000) + " -> " + Math.round(lat * 1000) + " ms: HELD by verified total " + Math.round(this._verified * 1000) + " ms (nothing moved)");
            else { this._latStep = true; this._latEvent("browser claim changed " + Math.round(m0 * 1000) + " -> " + Math.round(lat * 1000) + " ms: FOLLOWED (automatic mode; re-anchor and seek)"); }
          }
        } else this._latStepN = 0;
      }
      const h = this._hist[src]; h.push(lat); if (h.length > 15) h.shift();
      const sorted = h.slice().sort((a, b) => a - b);
      this._claimLat = sorted[sorted.length >> 1];
      if (this.lockClaim && h.length >= 15 && sorted[sorted.length - 1] - sorted[0] < 0.04 && this._claimLat >= 0.09) {
        this._lock = { lat: this._claimLat }; this.lockedMs = this._claimLat * 1000; this._devSince = 0; this._lowSince = 0;
        this.lockSrc = "fresh";
        this._latEvent("claim locked at " + Math.round(this.lockedMs) + " ms for this session (" + this.clockPath + ")");
        if (this.onLocked) { try { this.onLocked(this._lock.lat); this.storedMs = this.lockedMs; } catch (e) {} }
      }
      this._claimLat += extra; if (extra) this.clockPath += "+stream";
      return ct - this._claimLat;
    }

    _posAt(t) {
      const segs = this._segs;
      if (!segs.length) return 0;
      let s = segs[0];
      // Before the first sample is audible we extrapolate backwards: the start is
      // scheduled exactly, so the few ms of silence are not a sync error to correct.
      if (t <= s.t) return s.pos + (t - s.t) * s.rate;
      for (let i = segs.length - 1; i >= 0; i--) if (segs[i].t <= t) { s = segs[i]; break; }
      return s.pos + (t - s.t) * s.rate;
    }

    // ---- calibration helpers (0.6.0) -----------------------------------------
    outputNode() { return this._out || this.ctx.destination; }      // where the show's sound goes (same path as calibration beeps)
    setMuted(on) {                                                    // silence the show while keeping the schedule running
      this._muted = !!on;
      const g = this._gain, c = this.ctx;
      if (g) { try { g.gain.cancelScheduledValues(c.currentTime); g.gain.setValueAtTime(g.gain.value, c.currentTime); g.gain.linearRampToValueAtTime(on ? 0 : 1, c.currentTime + 0.03); } catch (e) {} }
    }

    // ---- element-like API ----------------------------------------------------
    get src() { return this._src; }
    set src(url) {
      this._stopNode(this.ctx.currentTime);
      // Same-URL reload is a recovery attempt, not another wait on the stuck promise.
      if (url === this._src) {
        this._discardBytes(url);
        if (this._next && this._next.url === url) this._next = null;
      }
      // Discard superseded current downloads, not the next-song prefetch.
      if (this._src && this._src !== url && this._src !== this._ahead) this._discardBytes(this._src);
      this._src = url; this.currentSrc = url;
      if (this._ahead === url) { this._ahead = null; this._prefetchProgress = null; }
      this.paused = true; this._pausedAt = 0;   // like the element's load algorithm
      this.readyState = 0; this.duration = NaN; this._segs = [];
      this._buf = null;                          // free the old PCM before decoding the new one
      this.error = null;
      const gen = ++this._gen;
      this._loadStage = url ? "loading" : "idle";
      if (!url) return;
      this._load(url, gen, 0);
    }
    load() {}
    _load(url, gen, attempt) {
      const next = this._next && this._next.url === url ? this._next : null;
      const pre = next ? next.p : null;
      this._next = null;
      this._loadStage = pre ? "predecoded/pending" : "loading";
      this._latEvent("audio load " + (attempt + 1) + ": " + url + (pre ? " (using predecode)" : ""));
      const ready = (buf) => {
        if (gen !== this._gen) return;
        this._buf = buf; this.duration = buf.duration; this.readyState = 4; this.decodeFails = 0;
        this._loadStage = "ready"; this.error = null;
        this._latEvent("audio decoded and ready: " + url + " (" + Math.round(buf.duration) + " s)");
        this._discardBytes(url);
        if (this.onReady) { try { this.onReady(); } catch (e2) {} }
      };
      // Only an already-resolved matching buffer can take the synchronous path.
      if (this.immediatePredecodedHandoff && next && next.buf) {
        this._latEvent("predecoded buffer promoted immediately: " + url);
        ready(next.buf); return;
      }
      (pre || this._decode(url)).then(ready, (e) => {
        if (gen !== this._gen) return;
        this._discardBytes(url);
        this._loadStage = "failed";
        this.error = String(e && e.message || e);
        this._latEvent("audio load failed: " + url + ": " + this.error);
        if (e && (e.httpStatus === 404 || e.httpStatus === 410)) { this.error = String(e.message); if (this.onReady) { try { this.onReady(); } catch (e2) {} } return; }
        if (e && e._net && attempt < 2) { this._loadStage = "retrying"; setTimeout(() => { if (gen === this._gen) this._load(url, gen, attempt + 1); }, 1500); return; }
        this.error = String(e && e.message || e);
        this.decodeFails++;
        if (!(e && e._net) && this.decodeFails >= 2 && this.onFatal) this.onFatal(this.error);
        else if (!(e && e._net)) { this._loadStage = "retrying"; setTimeout(() => { if (gen === this._gen) this._load(url, gen, attempt + 1); }, 1500); }
        else if (this.onReady) { try { this.onReady(); } catch (_) {} }
      });
    }
    // Next announced track: fetch the compressed bytes now (cheap), decode later.
    prefetchStatus() {
      const p = this._prefetchProgress;
      return p && p.url !== this._src ? p : null;
    }
    cancelPrefetch(url) {
      if (!url || url === this._src || this._ahead !== url) return;
      this._ahead = null; this._prefetchProgress = null;
      if (this._next && this._next.url === url) this._next = null;
      this._discardBytes(url);
    }
    prefetch(url) {
      if (!url || url === this._src) return;
      const prior = this._prefetchProgress;
      if (prior && prior.url === url && prior.phase !== "failed") return;
      this._ahead = url;
      const progress = this._prefetchProgress = {url, phase:"loading", percent:null};
      for (const k of [...this._bytes.keys()]) if (k !== url && k !== this._src) this._discardBytes(k);
      if (this._next && this._next.url !== url) this._next = null;
      const p = this._fetchBytes(url);
      p.then(() => { progress.phase = "loaded"; progress.percent = 100; }, () => { progress.phase = "failed"; progress.percent = null; if (this._bytes.get(url) === p) this._bytes.delete(url); });
      // Between songs (nothing decoded / paused) there is no PCM to protect: decode the announced track now so
      // the start is not waiting for a timer that a locked screen throttles.
      if (!this._buf || this.paused) p.then(() => { if (this._ahead === url && !this._next && this._src !== url) this._startPredecode(url); }, () => {});
    }
    _startPredecode(url) {
      const p = this._decode(url);
      const next = this._next = { url, p };
      if (this.immediatePredecodedHandoff) p.then(buf => {
        if (this._next === next) { next.buf = buf; this._latEvent("next song predecode complete: " + url); }
      }, () => {});
      p.catch(() => {
        if (this._next && this._next.p === p) {
          this._next = null; this._discardBytes(url);
          if (this._prefetchProgress && this._prefetchProgress.url === url) {
            this._prefetchProgress.phase = "failed"; this._prefetchProgress.percent = null;
          }
        }
      });
    }
    _discardBytes(url) {
      const controller = this._fetchControllers.get(url);
      this._fetchControllers.delete(url);
      this._bytes.delete(url);
      if (controller) try { controller.abort(); } catch (_) {}
    }
    _fetchBytes(url) {
      if (!this._bytes.has(url)) {
        const controller = typeof root.AbortController === "function" ? new root.AbortController() : null;
        if (controller) this._fetchControllers.set(url,controller);
        const progress = this._prefetchProgress && this._prefetchProgress.url === url ? this._prefetchProgress : null;
        let timer;
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            if (controller) controller.abort();
            reject(Object.assign(Error("Audio download timed out"),{_net:true}));
          },this._fetchTimeoutMs);
        });
        const request = Promise.resolve().then(() => this.fetch(url,controller ? {signal:controller.signal} : undefined)).then(async r => {
          if (r.ok === false) throw Object.assign(Error("HTTP " + r.status),{_net:true,httpStatus:r.status});
          const read = root.PhoneSync && root.PhoneSync.readAudioBytes;
          const bytes = read && progress ? await read(r,p => { progress.percent=p; }) : await r.arrayBuffer();
          if (!bytes.byteLength) throw Error("Empty audio response");
          return bytes;
        }).catch(e => { throw Object.assign(Error(String(e && e.message || e)),{_net:true,httpStatus:e && e.httpStatus}); });
        const p = Promise.race([request,timeout]).then(b => {
          clearTimeout(timer);
          if (this._fetchControllers.get(url) === controller) this._fetchControllers.delete(url);
          if (this._bytes.get(url) === p) this._latEvent("audio download complete: " + url + " (" + b.byteLength + " bytes)");
          return b;
        },e => {
          clearTimeout(timer);
          if (this._fetchControllers.get(url) === controller) this._fetchControllers.delete(url);
          throw e;
        });
        this._bytes.set(url,p);
      }
      return this._bytes.get(url);
    }
    _decode(url) {
      const c = this.ctx, bytes = this._fetchBytes(url);
      return bytes.then(ab => {
        // A discarded request must never start a decode after a stop or reload.
        if (this._bytes.get(url) !== bytes) throw Error("Audio load superseded");
        this._latEvent("audio decode started: " + url);
        if (this._src === url) this._loadStage = "decoding";
        let timer;
        const decoded = new Promise((res,rej) => {
          timer = setTimeout(() => rej(Error("Audio decode timed out")),this._decodeTimeoutMs);
          try {
            const p = c.decodeAudioData(ab,res,rej); // callbacks on older Safari
            if (p && p.then) p.then(res,rej);
          } catch (e) { rej(e); }
        });
        return decoded.then(b => { clearTimeout(timer); return b; }, e => { clearTimeout(timer); throw e; });
      });
    }
    // Decode the announced next track shortly before the current one ends.
    _maybePredecode(pos) {
      if (!this._ahead || this._next || !this._buf || this._ahead === this._src || !this._bytes.has(this._ahead)) return;
      if (this._buf.duration - pos > this.predecodeLeadSec) return;
      this._startPredecode(this._ahead);
    }

    get loadInFlight() { return /^(loading|decoding|predecoded\/pending|retrying)$/.test(this._loadStage || ""); }
    get ended() {
      return !!(this._buf && this._segs.length && this._posAt(this.ctx.currentTime - (this.audibleLatency || 0)) >= this.duration);
    }
    get currentTime() {
      if (!this._segs.length) return this._pausedAt || 0;
      const pos = this._posAt(this.audibleCtxTime());
      this._maybePredecode(pos);
      return Number.isFinite(this.duration) ? Math.min(pos, this.duration) : pos;
    }
    set currentTime(x) {
      this._pausedAt = x;
      if (!this.paused) this._startAt(x);
    }
    get playbackRate() { return this._rate; }
    set playbackRate(r) {
      if (!(r > 0)) return;
      this._rate = r;
      if (!this._node) return;
      // Apply at a known graph time so _segs stays exact.
      const t = this.ctx.currentTime + this.startLeadSec;
      const pos = this._posAt(t);
      this._node.playbackRate.setValueAtTime(r, t);
      this._segs.push({ t, pos, rate: r });
      this._trim();
    }
    play() {
      if (this.ctx.state === "suspended" && this.ctx.resume) { try { this.ctx.resume(); } catch (e) {} }
      if (this.paused) { this.paused = false; if (this._buf) this._startAt(this._pausedAt || 0); }
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this._pausedAt = this.currentTime;
      this.paused = true;
      this._stopNode(this.ctx.currentTime);
      this._segs = [];
    }

    // ---- internals -------------------------------------------------------------
    _startAt(pos) {
      if (!this._buf) return;
      const c = this.ctx, t = c.currentTime + this.startLeadSec;
      this._stopNode(t);
      const g = c.createGain(), n = c.createBufferSource();
      n.buffer = this._buf;
      n.playbackRate.setValueAtTime(this._rate, t);
      n.connect(g); g.connect(this._out || c.destination);
      if (this.tapNode) { try { g.connect(this.tapNode); } catch (e) {} }     // test hook: a copy of the output for a simulated microphone
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(this._muted ? 0 : 1, t + this.fadeSec);
      // `currentTime = pos` means "pos is at the speaker now": start further in by
      // the schedule lead plus the output latency, so it is.
      const ahead = (t - this.audibleCtxTime()) * this._rate;
      const off = Math.max(0, Math.min(pos + ahead, this._buf.duration));
      n.start(t, off);
      this._node = n; this._gain = g;
      this._segs = [{ t, pos: off, rate: this._rate }];
    }
    _stopNode(t) {
      const n = this._node, g = this._gain;
      if (!n) return;
      try {
        g.gain.setValueAtTime(this._muted ? 0 : 1, t);
        g.gain.linearRampToValueAtTime(0, t + this.fadeSec);
        n.stop(t + this.fadeSec);
      } catch (e) { try { n.stop(); } catch (e2) {} }
      this._node = null; this._gain = null;
    }
    _trim() { while (this._segs.length > 32) this._segs.shift(); }
  }

  WebAudioPlayer.build = "0.7.21";
  if (typeof module !== "undefined" && module.exports) module.exports = { WebAudioPlayer, keepaliveWavUrl };
  else { root.WebAudioPlayer = WebAudioPlayer; root.keepaliveWavUrl = keepaliveWavUrl; }
})(typeof globalThis !== "undefined" ? globalThis : this);
