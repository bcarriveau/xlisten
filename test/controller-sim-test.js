#!/usr/bin/env node
/*
 * Fast, deterministic controller test on a fake clock (no sockets, no sim):
 * the real www/sync-engine.js drives models of what a phone actually plays.
 *
 *   A  "chrome element, preservesPitch=true, old tuning"  -- MODEL of the Android
 *      drift Bill heard.  From Chromium's audio_renderer_algorithm.cc: with
 *      preservesPitch a rate within ~1/960 of 1.0 (20 ms OLA window at 48 kHz) is
 *      played as passthrough at exactly 1.0, larger ones go through WSOLA, and every
 *      passthrough<->WSOLA switch discards WSOLA state.  Modelled as: deadband,
 *      +-10 ms sawtooth between currentTime and the audible sound in WSOLA, and a
 *      0..10 ms unseen jump per mode switch.  (Informational: the numbers depend on
 *      the model.)
 *   B  chrome element, preservesPitch=false (resampler, linear), new tuning.
 *   C  WebAudioPlayer on a fake AudioContext (block-quantised currentTime, output
 *      latency, bouncing getOutputTimestamp, its own clock drift).
 * Asserts: B and C hold the AUDIBLE error p95 < 5 ms after settling, the rate never
 * jumps more than maxRateStep per decision, and C reports the right output latency.
 */
"use strict";
const { PhoneSyncClient, DEFAULTS, PROFILES } = require("../www/sync-engine.js");
const { WebAudioPlayer } = require("../www/webaudio-player.js");

let T = 0; // fake ms clock shared by everything
const rnd = (() => { let s = 12345; return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();

// ---- model of Chrome's <audio> pipeline ------------------------------------
class ChromeElement {
  constructor({ preservesPitch, driftPpm = 400, sampleRate = 48000, quantMs = 0, noiseMs = 0, hiccupMs = 0 }) {
    this.hiccupMs = hiccupMs; this._stallUntil = 0; this.hiccups = 0;
    this.preservesPitch = preservesPitch; this.driftPpm = driftPpm; this.quantMs = quantMs; this.noiseMs = noiseMs;
    this.band = 1 / Math.round(0.02 * sampleRate);
    this._rep = 0; this._aud = 0; this._t = T; this._rate = 1; this.paused = true; this.seeking = false;
    this.readyState = 0; this.duration = 300; this._mode = "pass"; this.modeSwitches = 0;
  }
  _eff() {
    if (!this.preservesPitch) return { mode: "resample", r: this._rate };
    if (Math.abs(this._rate - 1) < this.band) return { mode: "pass", r: 1 };
    return { mode: "wsola", r: this._rate };
  }
  _adv() {
    const dt = (T - this._t) / 1000; this._t = T;
    if (this.paused || this.seeking) return;
    // WebKit/iOS model: a rate change stalls the audio (and the clock with it) for hiccupMs
    const stalledMs = Math.max(0, Math.min(T, this._stallUntil) - (T - dt * 1000)), live = Math.max(0, dt - Math.min(dt * 1000, stalledMs) / 1000);
    const { r } = this._eff(), d = live * r * (1 + this.driftPpm * 1e-6);
    this._rep += d; this._aud += d;
  }
  get trueTime() { this._adv(); const saw = this._eff().mode === "wsola" ? 0.010 * Math.sin(this._rep * 2 * Math.PI / 0.37) : 0; return this._aud + saw; }
  get currentTime() {
    this._adv(); let p = this._rep;
    if (this.quantMs) p = Math.floor(p * 1000 / this.quantMs) * this.quantMs / 1000; // coarse currentTime (some phones)
    if (this.noiseMs) p += (rnd() - 0.5) * this.noiseMs / 1000;
    return p;
  }
  set currentTime(x) { this._adv(); this.seeking = true; this._seekDone = T + 100; this._seekTo = x; }
  get playbackRate() { return this._rate; }
  set playbackRate(r) {
    this._adv();
    if (this.hiccupMs && Math.abs(r - this._rate) > 1e-9) { this._stallUntil = T + this.hiccupMs; this.hiccups++; }
    this._rate = r;
    const m = this._eff().mode;
    if (m !== this._mode) { this._mode = m; this.modeSwitches++; if (this.preservesPitch) this._aud += 0.010 * rnd(); }
  }
  set src(s) { this._src = s; this.readyState = 4; this.paused = true; }
  get src() { return this._src; }
  load() {}
  play() { this._adv(); this.paused = false; return Promise.resolve(); }
  pause() { this._adv(); this.paused = true; }
  step() { if (this.seeking && T >= this._seekDone) { this._adv(); this.seeking = false; this._rep = this._aud = this._seekTo + 0.1 * (1 + this.driftPpm * 1e-6); this._t = T; } }
}

const { FakeCtx } = require("./fake-webaudio.js");

function pct(a, p) { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

async function run(name, audio, truth, tuning, seconds = 240) {
  T = 0;
  const c = new PhoneSyncClient({ wsUrl: "x", audio, now: () => T, WebSocketImpl: function () {}, audioBase: "/audio/", tuning });
  c.ws = { readyState: 1, send() {} };
  c.clock.offset = 0;
  // the show: started at T=0; the server clock = this clock
  const st = { t: "state", epoch: 1, file: "song.mp3", playing: true, pos: 0, at: 0, cb: 0, rate: 1 };
  c.state = st;
  const aud = [], obs = []; let maxStep = 0, lastRate = null, decisions = 0;
  const o = c.o;
  for (let ms = 0; ms <= seconds * 1000; ms += 10) {
    T = ms; st.cb = T;
    if (audio.step) audio.step();
    if (ms % o.tickMs === 0) {
      c._tick(); await null; await null; await null;
      const r = audio.playbackRate;
      if (lastRate !== null && r !== lastRate) { maxStep = Math.max(maxStep, Math.abs(r - lastRate)); decisions++; }
      lastRate = r;
    }
    if (ms > 30000 && ms % 50 === 0 && !audio.paused && !audio.seeking) {
      const a = truth(); if (a == null) continue;
      aud.push((a - ms / 1000) * 1000);
      if (c.lastErr != null) obs.push(c.lastErr * 1000);
    }
  }
  const abs = aud.map(Math.abs), r = {
    name, n: aud.length, audP95: pct(abs, 0.95), audMax: Math.max(...abs),
    audMean: aud.reduce((x, y) => x + y, 0) / aud.length,
    obsP95: pct(obs.map(Math.abs), 0.95), seeks: c.stats.seeks, rateChanges: decisions, maxStep,
    driftPpm: c.driftComp * 1e6, diag: c.diagnostics(),
  };
  console.log(`${name.padEnd(48)} audible p95 ${r.audP95.toFixed(1).padStart(5)} ms  max ${r.audMax.toFixed(1).padStart(5)}  mean ${r.audMean.toFixed(1).padStart(5)} | engine-reported p95 ${r.obsP95.toFixed(1).padStart(4)} ms | seeks ${r.seeks}  rate changes ${r.rateChanges}  max step ${r.maxStep.toFixed(4)}  drift ${r.driftPpm.toFixed(0)} ppm` + (audio.modeSwitches != null ? `  mode switches ${audio.modeSwitches}` : ""));
  return r;
}

(async () => {
  const OLD = { maxRateDelta: 0.02, maxRateDeltaBig: 0.05, maxRateStep: 1 };
  const a = new ChromeElement({ preservesPitch: true, driftPpm: 600 });
  const A = await run("A chrome element pp=true, old tuning (model)", a, () => a.trueTime, OLD);
  const b = new ChromeElement({ preservesPitch: false, driftPpm: 600 });
  const B = await run("B chrome element pp=false, new tuning", b, () => b.trueTime, {});
  const b2 = new ChromeElement({ preservesPitch: false, driftPpm: -900 });
  const B2 = await run("B2 same, phone clock -900 ppm", b2, () => b2.trueTime, {});
  const b3 = new ChromeElement({ preservesPitch: false, driftPpm: -250, quantMs: 20, noiseMs: 4 });
  const B3 = await run("B3 coarse currentTime (20 ms steps, 4 ms noise)", b3, () => b3.trueTime, {});
  // iOS: WebKit may stall audio ~100-250 ms on every playbackRate change (WebKit bug 163433)
  const w1 = new ChromeElement({ preservesPitch: false, driftPpm: 60, hiccupMs: 100 });
  const I0 = await run("I0 WebKit hiccup model (100 ms), 60 ppm, Android tuning", w1, () => w1.trueTime, {});
  const w2 = new ChromeElement({ preservesPitch: false, driftPpm: 60, hiccupMs: 100 });
  const I1 = await run("I1 same, iOS profile", w2, () => w2.trueTime, PROFILES.ios, 600);
  const w3 = new ChromeElement({ preservesPitch: false, driftPpm: -250, hiccupMs: 250, quantMs: 10 });
  const I2 = await run("I2 harsher: 250 ms hiccups, -250 ppm, 10 ms clock, iOS", w3, () => w3.trueTime, PROFILES.ios, 600);
  const ctx = new FakeCtx({ T: () => T, rnd, driftPpm: -150, latencySec: 0.085 });
  const w = new WebAudioPlayer({ ctx, fetch: () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }), now: () => T });
  const C = await run("C WebAudioPlayer (fake ctx, 85 ms latency)", w, () => ctx.audible(), {});

  let ok = true;
  const check = (cond, msg) => { if (!cond) { ok = false; console.log("  FAIL: " + msg); } };
  for (const r of [B, B2, C]) {
    check(r.n > 3000, `${r.name}: too few samples`);
    check(r.audP95 < 5, `${r.name}: audible p95 ${r.audP95.toFixed(1)} ms >= 5`);
    check(r.audMax < 15, `${r.name}: audible max ${r.audMax.toFixed(1)} ms >= 15`);
    check(r.maxStep <= DEFAULTS.maxRateStep + 1e-9, `${r.name}: rate step ${r.maxStep}`);
    check(r.seeks <= 2, `${r.name}: ${r.seeks} seeks`);
  }
  for (const r of [I1, I2]) {
    check(r.audP95 < 70 && r.audMax < 120, `${r.name}: audible p95 ${r.audP95.toFixed(1)} / max ${r.audMax.toFixed(1)} ms`);
    check(r.rateChanges <= 4 && r.diag.rateUnsafe, `${r.name}: ${r.rateChanges} rate changes in 10 min (each may cost a hiccup)`);
  }
  console.log(`(under the hiccup model Android tuning makes ${I0.rateChanges} rate changes in 4 min (${w1.hiccups} hiccups); iOS profile ${I1.rateChanges} in 10 min)`);
  // 20 ms steps hide up to 20 ms (mean ~10 ms) from the engine; what matters is no wander on top
  check(B3.audMax - Math.abs(B3.audMean) < 20, `B3: wander ${(B3.audMax - Math.abs(B3.audMean)).toFixed(1)} ms beyond its bias`);
  check(C.diag.path === "webaudio" && C.diag.clock === "outputTimestamp", "C: clock path " + C.diag.clock);
  check(Math.abs(C.diag.audLatMs - 85) < 4, "C: audible latency " + C.diag.audLatMs);
  console.log("C diagnostics:", JSON.stringify(C.diag));
  console.log(`(A is a model of the old behaviour: audible p95 ${A.audP95.toFixed(1)} ms vs reported ${A.obsP95.toFixed(1)} ms)`);
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL");
  process.exit(ok ? 0 : 1);
})();
