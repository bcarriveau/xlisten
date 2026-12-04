"use strict";
// A fake AudioContext / <audio> element for tests: block-quantised currentTime, a fixed output
// latency, a bouncing getOutputTimestamp, its own clock drift, suspend/interrupt, and a
// ground-truth audible() that says which track position is at the speaker.
class FakeParam {
  constructor(v) { this.ev = [{ t: -1, v }]; }
  setValueAtTime(v, t) { this.ev.push({ t, v }); this.ev.sort((a, b) => a.t - b.t); }
  linearRampToValueAtTime() {}
}
class FakeEl {
  constructor() { this.paused = true; this.loop = false; this.srcObject = null; this.listeners = {}; this.plays = 0; }
  addEventListener(n, f) { (this.listeners[n] = this.listeners[n] || []).push(f); }
  play() { const was = this.paused; this.paused = false; this.plays++; if (was) (this.listeners.play || []).forEach((f) => f()); return Promise.resolve(); }
  pause() { const was = !this.paused; this.paused = true; if (was) (this.listeners.pause || []).forEach((f) => f()); }
  removeAttribute() {} load() {}
  set src(v) { this._src = v; } get src() { return this._src; }
}
class FakeCtx {
  // T: () => ms clock; rnd: () => [0,1)
  constructor({ T, rnd, driftPpm = -150, latencySec = 0.085, sr = 48000, extraSec = 0, tsJitterMs = 6 }) {
    Object.assign(this, { T, rnd, driftPpm, latencySec, sr, extraSec, tsJitterMs });
    this.state = "running"; this.destination = { dest: true }; this._susp = null; this._lost = 0;
    this.outputLatency = latencySec - 0.01; this.baseLatency = 0.01; this.sources = [];
    this.decodes = 0; this.failDecode = 0; this.resumeCalls = 0; this.onstatechange = null; this.allowResume = false;
  }
  get _tEff() { return (this._susp != null ? this._susp : this.T()) - this._lost; }
  get _clock() { return this._tEff / 1000 * (1 + this.driftPpm * 1e-6); }
  get currentTime() { const q = 128 / this.sr; return Math.floor(this._clock / q) * q; }
  getOutputTimestamp() {
    const ct = this.currentTime;
    const blockAt = ct / (1 + this.driftPpm * 1e-6) * 1000 + this._lost; // perf time the block started
    return { contextTime: Math.max(0, ct - this.latencySec), performanceTime: blockAt + (this.rnd() - 0.5) * this.tsJitterMs };
  }
  // the browser (not the page) interrupts / lets go
  browserSuspend(state = "interrupted") { if (this._susp == null) this._susp = this.T(); this._set(state); }
  browserResume() { if (this._susp != null) { this._lost += this.T() - this._susp; this._susp = null; } this._set("running"); }
  _set(s) { this.state = s; if (this.onstatechange) this.onstatechange(); }
  resume() { this.resumeCalls++; if (this.allowResume) this.browserResume(); return Promise.resolve(); }
  suspend() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
  createMediaStreamDestination() { return { stream: { fake: true }, isStreamDest: true }; }
  createGain() { return { gain: new FakeParam(1), connect(to) { this.to = to; } }; }
  createBuffer(ch, len, sr) { const d = new Float32Array(len); return { length: len, sampleRate: sr, getChannelData() { return d; } }; }
  createBufferSource() {
    const ctx = this;
    const n = { playbackRate: new FakeParam(1), connect(g) { n.g = g; }, start(t, off) { n.t0 = t; n.off = off; ctx.sources.push(n); }, stop(t) { n.tEnd = t; } };
    return n;
  }
  decodeAudioData(ab, ok, bad) {
    if (this.failDecode > 0) { this.failDecode--; const e = new Error("EncodingError: Unable to decode audio data"); if (bad) bad(e); return Promise.reject(e); }
    this.decodes++; const b = { duration: 300, id: this.decodes }; ok(b); return Promise.resolve(b);
  }
  // ground truth: the track position that is at the speaker now (null: nothing audible)
  audible() {
    if (this._susp != null) return null;
    const at = this._clock - this.latencySec - (this._extraActive ? this.extraSec : 0);
    let cur = null;
    for (const n of this.sources) if (!n._ka && n.t0 <= at && !(n.tEnd <= at)) cur = n;
    if (!cur) return null;
    this._extraActive = !!(cur.g && cur.g.to && cur.g.to.isStreamDest);
    let pos = cur.off, t = cur.t0;
    const ev = cur.playbackRate.ev; let rate = ev[0].v;
    for (const e of ev) { if (e.t <= cur.t0) { rate = e.v; continue; } if (e.t > at) break; pos += (e.t - t) * rate; t = e.t; rate = e.v; }
    return pos + (at - t) * rate;
  }
}
module.exports = { FakeCtx, FakeEl, FakeParam };
