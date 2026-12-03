/*
 * WebAudioPlayer: an <audio>-element look-alike that plays through Web Audio,
 * so the sync engine can drive it unchanged (src, load, readyState, duration,
 * paused, seeking, play(), pause(), currentTime, playbackRate).
 *
 * Why: with an <audio> element, Chrome's currentTime is its own estimate and
 * playbackRate goes through Chrome's pitch-preserving stretcher (WSOLA), whose
 * timing is non-linear.  Here every sample we schedule is known, so
 *   audible position = position of the sample at the speaker right now
 * is computed exactly from our own schedule plus AudioContext.getOutputTimestamp()
 * (fallback: currentTime - outputLatency - baseLatency).
 *
 * Costs: the whole track is decoded to PCM (about 90 MB for 4 minutes of stereo
 * at 48 kHz), and the next announced track is decoded ahead.  Opt-in via
 * index.html?engine=webaudio until it is proven on real phones.
 *
 * No dependencies.  Exposes globalThis.WebAudioPlayer (browser) / module.exports (Node).
 */
(function (root) {
  "use strict";

  class WebAudioPlayer {
    constructor(opts) {
      opts = opts || {};
      this.ctx = opts.ctx;                       // a running AudioContext (create it in a tap)
      this.fetch = opts.fetch || ((u) => root.fetch(u));
      this.perfNow = opts.now || (() => performance.now());
      this.startLeadSec = opts.startLeadSec == null ? 0.03 : opts.startLeadSec; // schedule this far ahead of the render clock
      this.fadeSec = opts.fadeSec == null ? 0.006 : opts.fadeSec;               // crossfade on seeks (no clicks)
      this.engineName = "webaudio";
      this.exactSeek = true;                     // seeks land where asked: the engine needs no seek lead
      this.preservesPitch = false;               // resampling: rate changes are exact and linear
      this._src = ""; this.currentSrc = "";
      this.readyState = 0; this.duration = NaN; this.paused = true; this.seeking = false;
      this._rate = 1;
      this._buf = null; this._node = null; this._gain = null;
      this._segs = [];                           // [{t: graph time, pos: track s, rate}] - what plays when
      this._cache = new Map();                   // url -> Promise<AudioBuffer>  (current + one ahead)
      this._latHist = [];
      this.clockPath = "none";
      this._gen = 0;
    }

    // ---- diagnostics -------------------------------------------------------
    get outputLatency() { const c = this.ctx; return c && typeof c.outputLatency === "number" ? c.outputLatency : null; }
    get baseLatency() { const c = this.ctx; return c && typeof c.baseLatency === "number" ? c.baseLatency : null; }

    // Graph (context) time of the sample reaching the speaker right now.
    audibleCtxTime() {
      const c = this.ctx, ct = c.currentTime;
      let lat = null;
      if (typeof c.getOutputTimestamp === "function") {
        const ts = c.getOutputTimestamp();
        if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
          const audible = ts.contextTime + (this.perfNow() - ts.performanceTime) / 1000;
          lat = ct - audible;
          if (!(lat > -0.05 && lat < 1.5)) lat = null; // nonsense (e.g. after long silence on old Android Chrome)
          else this.clockPath = "outputTimestamp";
        }
      }
      if (lat === null) {
        lat = (this.outputLatency || 0) + (this.baseLatency || 0);
        this.clockPath = this.outputLatency != null ? "outputLatency" : (this.baseLatency != null ? "baseLatency" : "ctxTime");
      }
      // The output latency is constant while a stream runs; a median over the
      // last reads removes Chrome's timestamp bounce and the 128-frame steps.
      this._latHist.push(lat);
      if (this._latHist.length > 15) this._latHist.shift();
      const s = this._latHist.slice().sort((a, b) => a - b);
      this.audibleLatency = s[s.length >> 1];
      return ct - this.audibleLatency;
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

    // ---- element-like API ----------------------------------------------------
    get src() { return this._src; }
    set src(url) {
      this._stopNode(this.ctx.currentTime);
      this._src = url; this.currentSrc = url;
      this.paused = true; this._pausedAt = 0;   // like the element's load algorithm
      this.readyState = 0; this.duration = NaN; this._buf = null; this._segs = [];
      const gen = ++this._gen;
      if (!url) return;
      this._decode(url).then((buf) => {
        if (gen !== this._gen) return;
        this._buf = buf; this.duration = buf.duration; this.readyState = 4;
        for (const k of [...this._cache.keys()]) if (k !== url && k !== this._ahead) this._cache.delete(k);
      }, (e) => { if (gen === this._gen) { this.error = String(e); this._cache.delete(url); } });
    }
    load() {}
    // Decode the next announced track while this one plays (keeps memory to two tracks).
    prefetch(url) {
      this._ahead = url;
      for (const k of [...this._cache.keys()]) if (k !== url && k !== this._src) this._cache.delete(k);
      this._decode(url).catch(() => this._cache.delete(url));
    }
    _decode(url) {
      if (!this._cache.has(url)) {
        this._cache.set(url, this.fetch(url).then((r) => {
          if (r.ok === false) throw new Error("HTTP " + r.status);
          return r.arrayBuffer();
        }).then((ab) => new Promise((res, rej) => {
          const p = this.ctx.decodeAudioData(ab, res, rej);  // callback form: old Safari has no promise
          if (p && p.then) p.then(res, rej);
        })));
      }
      return this._cache.get(url);
    }

    get currentTime() {
      if (!this._segs.length) return this._pausedAt || 0;
      return this._posAt(this.audibleCtxTime());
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
      n.connect(g); g.connect(c.destination);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(1, t + this.fadeSec);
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
        g.gain.setValueAtTime(1, t);
        g.gain.linearRampToValueAtTime(0, t + this.fadeSec);
        n.stop(t + this.fadeSec);
      } catch (e) { try { n.stop(); } catch (e2) {} }
      this._node = null; this._gain = null;
    }
    _trim() { while (this._segs.length > 32) this._segs.shift(); }
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { WebAudioPlayer };
  else root.WebAudioPlayer = WebAudioPlayer;
})(typeof globalThis !== "undefined" ? globalThis : this);
