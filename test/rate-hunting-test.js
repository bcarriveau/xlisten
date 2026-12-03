#!/usr/bin/env node
/*
 * 0.5.1: why did Bill's Android (Web Audio) hunt +-0.5 % in playbackRate while errMs was only ~6 ms?
 * Reproduces the input noise on a fake clock and compares the 0.5.0 controller with the 0.5.1 one.
 *
 * Input noise (all SIMULATED, from what the real status.json and the FPP 9.5 source show):
 *   - FPP reports its position as a staircase of 46.44 ms steps (SDLOut: 2048-frame audio chunks):
 *     13.4 ms rms around the truth.  The server smooths it with a least-squares line over a window:
 *     3 s in 0.5.0, 30 s in 0.5.1 (JS replica of src/RelayIn.h Timeline), and sends that as the target.
 *   - getOutputTimestamp() jitter (the fake context's: +-3 ms uniform; Android reports coarser, so a run
 *     with +-10 ms is included).
 * Metric: std of the controller's playbackRate (ppm around its mean) over 100..300 s, the largest
 * excursion from the mean, and the audible error (ground truth from the fake context).
 */
"use strict";
const { PhoneSyncClient } = require("../www/sync-engine.js");
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { FakeCtx } = require("./fake-webaudio.js");

const fetchOk = () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) });
const OLD = { driftGain: 0.02, errEmaAlpha: 1, slowHorizonSec: 1.5, rateEnterSec: 0.004, rateExitSec: 0.001, maxRateStepSmall: 0.02, rateQuantum: 0.0001 };
const Q = 46.44;

// JS replica of the server's Timeline fit (LS line over the last `win` ms, slope 1 below 4 s of data)
class ServerFilter {
  constructor(win) { this.win = win; this.w = []; this.rec = []; this.pred = null; }
  add(t, pos) {
    if (this.pred) {   // recent-bias detector (a real shift of the timeline shows up as a mean residual of 8+ ms over 2 s)
      const r = pos - this.pred(t); this.rec.push([t, r]); while (this.rec[0][0] < t - 2000) this.rec.shift();
      if (t - this.rec[0][0] > 1500 && Math.abs(this.rec.reduce((a, [, q]) => a + q, 0) / this.rec.length) > 0.008) { this.w = this.w.filter(([x]) => t - x <= 1500); this.rec = []; }
    }
    this.w.push([t, pos]); while (this.w[0][0] < t - this.win) this.w.shift();
    const n = this.w.length, span = t - this.w[0][0];
    if (n < 10 || span < (this.win <= 5000 ? 600 : 4000)) { const a = this.w.map(([x, y]) => y - (x - t) / 1000).sort((p, q) => p - q); const m = a[n >> 1]; this.pred = (x) => m + (x - t) / 1000; return m; }
    let mx = 0, my = 0; for (const [x, y] of this.w) { mx += x; my += y; } mx /= n; my /= n;
    let sxx = 0, sxy = 0; for (const [x, y] of this.w) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); }
    const b = sxy / sxx * 1000; const bb = b > 0.98 && b < 1.02 ? b : 1;
    this.pred = (x) => my + bb * (x - mx) / 1000;
    return my + bb * (t - mx) / 1000;
  }
}

async function run({ seconds = 300, source, filterMs, tuning = {}, tsJitterMs = 6, stepAt = 0 }) {
  let T = 0, SRV = 777000;
  const rnd = (() => { let s = 4242; return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();
  const ctx = new FakeCtx({ T: () => T, rnd, driftPpm: -150, latencySec: 0.185, tsJitterMs });
  const audio = new WebAudioPlayer({ ctx, fetch: fetchOk, now: () => T });
  const c = new PhoneSyncClient({ wsUrl: "x", audio, now: () => T, WebSocketImpl: function () {}, audioBase: "/audio/", tuning });
  const pings = [], inflight = []; let nextPing = 0;
  c.ws = { readyState: 1, send(m) { const j = JSON.parse(m); if (j.t === "ping") pings.push(j); } };
  c._schedulePing = (d) => { nextPing = T + d; };
  const st = { t: "state", epoch: 1, file: "song.mp3", playing: true, pos: 0, at: 0, cb: 0, rate: 1 };
  c.state = st;
  const f = filterMs ? new ServerFilter(filterMs) : null;
  const rates = [], errs = []; let offset = 0;
  for (let ms = 0; ms <= seconds * 1000; ms += 10) {
    T = ms;
    if (stepAt && ms === stepAt * 1000) offset = 0.025;           // the show timeline moves 25 ms (a real error)
    if (ms % 22 === 0) {                                          // one FPP report every ~22 ms
      const s = ms / 1000 + offset;
      let rep = s;
      if (source === "staircase") rep = Math.floor(s * 1000 / Q) * Q / 1000 + Q / 2000;
      if (source === "gauss14") { let g = 0; for (let i = 0; i < 12; i++) g += rnd(); rep = s + (g - 6) * 0.0135; }
      const est = f ? f.add(ms + SRV, rep) : rep;
      st.pos = est; st.at = ms + SRV; st.cb = ms + SRV;
    }
    if (ms >= nextPing) { nextPing = Infinity; c._ping(); }
    while (pings.length) { const p = pings.shift(); inflight.push({ at: T + 10, id: p.id, s: T + 5 + SRV }); }
    while (inflight.length && inflight[0].at <= T) { const x = inflight.shift(); c._onMessage(JSON.stringify({ t: "pong", id: x.id, s: x.s, r: x.s })); }
    if (ms % c.o.tickMs === 0) { c._tick(); await null; await null; await null; }
    if (ms > 20000 && ms % 1000 === 0 && !audio.paused) rates.push([ms / 1000, audio.playbackRate]);
    if (ms > 20000 && ms % 50 === 0 && !audio.paused) { const a = ctx.audible(); if (a != null) errs.push([ms / 1000, (a - (ms / 1000 + offset)) * 1000]); }
  }
  if (process.env.SERIES) { const a = +process.env.SERIES; console.log(errs.filter(([t]) => t >= a && t < a + 40 && Math.round(t * 20) % 20 === 0).map(([t, e]) => t.toFixed(0) + ":" + e.toFixed(1)).join(" ")); console.log(rates.filter(([t]) => t >= a && t < a + 40).map(([t, r]) => r.toFixed(4)).join(" ")); }
  const rr = rates.filter(([t]) => t >= (+process.env.RS || 100) && (!stepAt || t < stepAt)).map(([, r]) => r);
  const m = rr.reduce((x, y) => x + y, 0) / rr.length;
  const sd = Math.sqrt(rr.reduce((x, y) => x + (y - m) ** 2, 0) / rr.length) * 1e6;
  const mx = Math.max(...rr.map((r) => Math.abs(r - m))) * 1e6;
  const ae = errs.filter(([t]) => t >= (+process.env.RS || 100) && (!stepAt || t < stepAt)).map(([, e]) => Math.abs(e)).sort((x, y) => x - y);
  let rec = null;
  if (stepAt) { let since = null; for (const [t, e] of errs) { if (t < stepAt) continue; if (Math.abs(e) < 8) { if (since === null) since = t; if (t - since >= 2) { rec = since - stepAt; break; } } else since = null; } }
  return { c, sd, mx, p95: ae[Math.floor(0.95 * ae.length)], rms: Math.sqrt(ae.reduce((x, y) => x + y * y, 0) / ae.length), rec, seeks: c.stats.seeks, changes: c.stats.rateChanges || 0 };
}

(async () => {
  let ok = true; const check = (cnd, m) => { if (!cnd) { ok = false; console.log("  FAIL: " + m); } };
  const row = (n, r) => console.log(`${n.padEnd(52)} rate std ${r.sd.toFixed(0).padStart(5)} ppm  max dev ${r.mx.toFixed(0).padStart(5)} ppm  audible rms ${r.rms.toFixed(1)} p95 ${r.p95.toFixed(1)} ms  seeks ${r.seeks}`);
  console.log("SIMULATED, 300 s each, rate statistics over 100-300 s (0.05 % = 500 ppm)");
  const A = await run({ source: "staircase", filterMs: 3000, tuning: OLD });          row("0.5.0 (3 s fit, old controller)", A);
  const B = await run({ source: "staircase", filterMs: 3000 });                       row("0.5.1 controller only (3 s fit)", B);
  const C = await run({ source: "staircase", filterMs: 30000 });                      row("0.5.1 server filter + controller (30 s fit)", C);
  const D = await run({ source: "staircase", filterMs: 30000, tuning: OLD });         row("0.5.1 server filter only (old controller)", D);
  const E = await run({ source: "gauss14", filterMs: 0, tuning: OLD });               row("worst case: raw 14 ms rms target, old controller", E);
  const F = await run({ source: "gauss14", filterMs: 0 });                            row("worst case: raw 14 ms rms target, new controller", F);
  const G = await run({ source: "staircase", filterMs: 30000, tsJitterMs: 20 });      row("30 s fit + new controller, outputTimestamp +-10 ms", G);
  const H = await run({ source: "staircase", filterMs: 3000, tsJitterMs: 20, tuning: OLD }); row("0.5.0, outputTimestamp +-10 ms", H);
  const S = await run({ source: "staircase", filterMs: 30000, stepAt: 120 });
  console.log(`real error: show timeline moves +25 ms at 120 s -> back under 8 ms in ${S.rec == null ? "never" : S.rec.toFixed(1) + " s"} (0.5.0 controller: ${(await run({ source: "staircase", filterMs: 30000, stepAt: 120, tuning: OLD })).rec} s)`);
  check(C.sd < 250, `0.5.1 rate std ${C.sd.toFixed(0)} ppm not < 250`);
  check(C.mx < 500, `0.5.1 max rate deviation ${C.mx.toFixed(0)} ppm not < 500 (0.05 %)`);
  check(G.mx < 1500 && G.sd < 300, `outputTimestamp +-10 ms: std ${G.sd.toFixed(0)} max deviation ${G.mx.toFixed(0)} ppm`);
  check(A.sd > 2 * C.sd, "0.5.0 should hunt at least twice as much");
  check(F.sd < E.sd, "controller alone should hunt less with a raw 14 ms target");
  check(C.p95 < 8, `audible p95 ${C.p95.toFixed(1)} ms`);
  check(S.rec != null && S.rec < 8, "a real 25 ms error is not corrected within 8 s");
  console.log(ok ? "\nRESULT: PASS" : "\nRESULT: FAIL"); process.exit(ok ? 0 : 1);
})();
