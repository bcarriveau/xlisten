#!/usr/bin/env node
/*
 * Fault-injection test for the self-healing added in 0.4.2: each case breaks one piece of
 * per-session state on a fake clock (no sockets) and checks that the audible error comes back
 * under 8 ms WITHOUT a page reload, that the watchdog says why, and (for comparison) how long
 * it takes with the watchdog switched off.  A baseline case checks that nothing fires when
 * nothing is wrong.  "audible error" = ground truth from the fake AudioContext, not what the engine believes.
 */
"use strict";
const { PhoneSyncClient } = require("../www/sync-engine.js");
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { FakeCtx } = require("./fake-webaudio.js");

let T = 0, SRV = 0; // phone clock; SRV = server clock offset (server = T + SRV)
const rnd = (() => { let s = 4242; return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();
const fetchOk = () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) });

async function show({ seconds = 150, injects = [], tuning = {}, ctxOpts = {}, rttMs = 10 }) {
  T = 0; SRV = 0;
  const ctx = new FakeCtx(Object.assign({ T: () => T, rnd, driftPpm: -150, latencySec: 0.085 }, ctxOpts));
  const audio = new WebAudioPlayer({ ctx, fetch: fetchOk, now: () => T });
  const c = new PhoneSyncClient({ wsUrl: "x", audio, now: () => T, WebSocketImpl: function () {}, audioBase: "/audio/", tuning });
  const pings = [], inflight = []; let nextPing = 0;
  c.ws = { readyState: 1, send(m) { const j = JSON.parse(m); if (j.t === "ping") pings.push(j); } };
  c._schedulePing = (d) => { nextPing = T + d; };
  const st = { t: "state", epoch: 1, file: "song.mp3", playing: true, pos: 0, at: 0, cb: 0, rate: 1 };
  c.state = st;
  const errs = [];  // [t, audible error ms]
  let injected = 0;
  for (let ms = 0; ms <= seconds * 1000; ms += 10) {
    T = ms; st.cb = T + SRV;
    for (const inj of injects) if (!inj.done && ms >= inj.at * 1000) { inj.done = true; inj.fn(c, ctx, audio); injected = ms; }
    if (ms >= nextPing && ms >= 0) { nextPing = Infinity; c._ping(); }   // _ping re-arms through _schedulePing
    while (pings.length) { const p = pings.shift(); inflight.push({ at: T + rttMs, id: p.id, s: T + rttMs / 2 + SRV }); }
    while (inflight.length && inflight[0].at <= T) { const x = inflight.shift(); c._onMessage(JSON.stringify({ t: "pong", id: x.id, s: x.s, r: x.s })); }
    if (ms % c.o.tickMs === 0) { c._tick(); await null; await null; await null; }
    if (ms > 20000 && ms % 50 === 0 && !audio.paused) {
      const a = ctx.audible(); if (a == null) continue;
      errs.push([ms / 1000, (a - (ms + SRV) / 1000) * 1000]);
    }
  }
  return { c, audio, ctx, errs, injectedAt: injected / 1000 };
}
// first time after t0 from which |err| < lim ms for `hold` s; null if never
function recovery(errs, t0, lim = 8, hold = 3) {
  let since = null;
  for (const [t, e] of errs) {
    if (t < t0) continue;
    if (Math.abs(e) < lim) { if (since === null) since = t; if (t - since >= hold) return since - t0; } else since = null;
  }
  return null;
}
const peak = (errs, t0, t1) => Math.max(0, ...errs.filter(([t]) => t >= t0 && t <= t1).map(([, e]) => Math.abs(e)));
const p95 = (errs, t0) => { const a = errs.filter(([t]) => t >= t0).map(([, e]) => Math.abs(e)).sort((x, y) => x - y); return a[Math.floor(0.95 * a.length)] || 0; };

(async () => {
  let ok = true;
  const check = (c, m) => { if (!c) { ok = false; console.log("  FAIL: " + m); } };
  const fmt = (x) => (x == null ? "never" : x.toFixed(1) + " s");
  const reasons = (c) => c.reanchorLog.map((x) => x.reason).join(",") || "none";

  // 0. nothing wrong: nothing may fire
  const base = await show({ seconds: 240 });
  console.log(`0 baseline, 4 min: audible p95 ${p95(base.errs, 30).toFixed(1)} ms; re-anchors ${base.c.stats.reanchors} (${reasons(base.c)}); clock steps ${base.c.stats.clockSteps}; ctx jumps ${base.audio.ctxJumps}; latency steps ${base.audio.latSteps}`);
  if (process.env.DBG) { const e = base.errs; console.log('  mean', (e.reduce((x, y) => x + y[1], 0) / e.length).toFixed(2), 'offset', base.c.clock.offset, 'rtt', base.c.clock.rtt, 'lat', base.audio.audibleLatency, 'series', e.filter((_, i) => i % 400 === 0).map((x) => x[1].toFixed(1)).join(' ')); }
  check(base.c.stats.reanchors === 0 && base.audio.ctxJumps === 0 && base.audio.latSteps === 0 && base.c.stats.clockSteps === 0, "false alarm in the healthy baseline");
  check(p95(base.errs, 30) < 5, "baseline accuracy");

  // 1. output latency changes by +100 ms (Bluetooth connects / route switch) at t=60 s
  const lat = (c, ctx) => { ctx.latencySec = 0.185; };
  const l1 = await show({ injects: [{ at: 60, fn: lat }] });
  const l0 = await show({ injects: [{ at: 60, fn: lat }], tuning: { watchdog: false } });
  console.log(`1 output latency +100 ms: recovered in ${fmt(recovery(l1.errs, 60))} (peak ${peak(l1.errs, 60, 70).toFixed(0)} ms); re-anchors ${reasons(l1.c)}; without watchdog ${fmt(recovery(l0.errs, 60))}`);
  check(recovery(l1.errs, 60) !== null && recovery(l1.errs, 60) < 16, "latency step: not recovered within 16 s (0.6.11: a claim step is followed only after it persisted for 10 s; was 5 s)");
  check(l1.audio.latSteps >= 1 && /latency-step/.test(reasons(l1.c)), "latency step not reported");

  // 2. server clock offset steps +80 ms at t=60 s (the phone's monotonic clock paused during sleep, fppd restarted ...)
  const step = () => { SRV += 80; };
  const s1 = await show({ injects: [{ at: 60, fn: step }] });
  const s0 = await show({ injects: [{ at: 60, fn: step }], tuning: { watchdog: false } });
  console.log(`2 clock offset step +80 ms: recovered in ${fmt(recovery(s1.errs, 60))}; re-anchors ${reasons(s1.c)} (clock steps ${s1.c.stats.clockSteps}); without watchdog ${fmt(recovery(s0.errs, 60))}`);
  check(recovery(s1.errs, 60) !== null && recovery(s1.errs, 60) < 8, "clock step: not recovered within 8 s");
  check(s1.c.stats.clockSteps >= 1 && /clock-step/.test(reasons(s1.c)), "clock step not reported");
  // a Wi-Fi spike (a few very slow, asymmetric round trips) must NOT look like a step
  let spike = 0;
  const sp = await show({ seconds: 120, rttMs: 10, injects: [{ at: 60, fn: (c) => { const orig = c.clock.add.bind(c.clock); c.clock.add = (c0, s, r, c1) => (spike++ < 3 ? orig(c0, s + 75, r + 75, c1 + 80) : orig(c0, s, r, c1)); } }] });
  console.log(`2b three slow asymmetric pongs (rtt ~100 ms): re-anchors ${reasons(sp.c)}; audible p95 after ${p95(sp.errs, 62).toFixed(1)} ms`);
  check(sp.c.stats.reanchors === 0, "Wi-Fi spike caused a re-anchor");

  // 3. learned drift mis-learned at the +1 % bound at t=60 s
  const drift = (c) => { c.driftComp = 0.01; };
  const d1 = await show({ injects: [{ at: 60, fn: drift }], seconds: 200 });
  const d0 = await show({ injects: [{ at: 60, fn: drift }], tuning: { watchdog: false }, seconds: 200 });
  console.log(`3 drift mis-learned (+1 %): recovered in ${fmt(recovery(d1.errs, 60))} (peak ${peak(d1.errs, 60, 120).toFixed(0)} ms); re-anchors ${reasons(d1.c)}; without watchdog ${fmt(recovery(d0.errs, 60))} (peak ${peak(d0.errs, 60, 120).toFixed(0)} ms)`);
  check(recovery(d1.errs, 60) !== null && recovery(d1.errs, 60) < 40, "mis-learned drift: not recovered within 40 s");
  check(/one-sided|stuck-error|rates-pinned/.test(reasons(d1.c)), "mis-learned drift not reported");
  check(Math.abs(d1.c.driftComp) < 0.002, "drift not relearned sanely");

  // 4. audio context time jumps +0.5 s (clock discontinuity) at t=60 s
  const jump = (c, ctx) => { ctx._lost -= 500; };
  const j1 = await show({ injects: [{ at: 60, fn: jump }] });
  console.log(`4 context clock jump +0.5 s: recovered in ${fmt(recovery(j1.errs, 60))}; re-anchors ${reasons(j1.c)} (context jumps ${j1.audio.ctxJumps})`);
  check(recovery(j1.errs, 60) !== null && recovery(j1.errs, 60) < 5, "context jump: not recovered within 5 s");
  check(j1.audio.ctxJumps >= 1 && /ctx-jump/.test(reasons(j1.c)), "context jump not reported");

  // 5. a rate-change stall flagged seek-only mode once: it must be retried, not latched for the session
  {
    const a = stubAudio(); const c = mkClient(a);
    c.rateUnsafe = true; c.rateUnsafeAt = 0; c.unsafeStrikes = 1;
    T = 5 * 60000; tickN(c, 3); check(c.rateUnsafe === true, "seek-only mode retried too early");
    T = 11 * 60000; tickN(c, 3);
    console.log(`5 seek-only mode retried after 10 min: rateUnsafe=${c.rateUnsafe} retries=${c.stats.rateRetries}`);
    check(c.rateUnsafe === false && c.stats.rateRetries === 1, "seek-only mode never retried");
    // ...and a Web Audio schedule can never be flagged by the stall detector
    const w = new WebAudioPlayer({ ctx: new FakeCtx({ T: () => T, rnd }), fetch: fetchOk, now: () => T });
    check(w.exactSeek === true, "web audio engine should be exactSeek (no stall detector)");
  }
  // 6. element stuck seeking / stuck loading: re-load instead of waiting for a reload of the page
  {
    const a = stubAudio({ seekingForever: true }); const c = mkClient(a);
    T = 0; tickN(c, 1); a._ready = true; const srcSets = a.srcSets;
    for (let i = 0; i < 40; i++) { T += 200; c.state.cb = T; c._tick(); }
    console.log(`6a element stuck in "seeking": re-anchors ${reasons(c)}; source re-set ${a.srcSets - srcSets}x`);
    check(/seek-stuck/.test(reasons(c)) && a.srcSets > srcSets, "stuck seeking not repaired");
    const b = stubAudio({ neverReady: true }); const c2 = mkClient(b);
    // This fake clock must not depend on Node's real fetch or a relative URL.
    // Simulate an available file whose media element still cannot load metadata.
    c2.audioProbeFetch = () => Promise.resolve({ ok: true, status: 200 });
    T = 0; for (let i = 0; i < 160; i++) {
      T += 200; c2.state.cb = T; c2._tick();
      for (let j = 0; j < 12; j++) await null;
    }
    console.log(`6b element never gets metadata: re-anchors ${reasons(c2)}; source set ${b.srcSets}x`);
    check(/load-stuck/.test(reasons(c2)) && b.srcSets >= 2, "stuck loading not retried");
  }
  // 7. "next track" prefetch must work on every pass through the playlist, not once per page load
  {
    const a = stubAudio(); const c = mkClient(a);
    T = 0; tickN(c, 1);
    c._onMessage(JSON.stringify({ t: "prepare", file: "b.mp3" })); c._onMessage(JSON.stringify({ t: "prepare", file: "b.mp3" }));
    c.state = Object.assign({}, c.state, { file: "b.mp3" }); T += 200; c._tick();   // b becomes current
    c.state = Object.assign({}, c.state, { file: "a.mp3" }); T += 200; c._tick();   // loop around...
    c._onMessage(JSON.stringify({ t: "prepare", file: "b.mp3" }));                  // ...and b is announced again
    console.log(`7 prefetch on the second pass through the playlist: ${a.prefetches} prefetch calls (want 2)`);
    check(a.prefetches === 2, "prefetch skipped on the second pass");
  }
  // 8. song start resets implausible learned drift; epoch change forces one clean seek
  {
    const a = stubAudio(); const c = mkClient(a);
    T = 0; tickN(c, 1); c.driftComp = 0.006;
    c.state = Object.assign({}, c.state, { file: "other.mp3" }); T += 200; c._tick();
    check(c.driftComp === 0 && c.stats.driftResets === 1, "implausible drift survived a song change");
    const r0 = c.stats.resyncs || 0; c._onMessage(JSON.stringify(Object.assign({}, c.state, { t: "state", epoch: 99 })));
    check((c.stats.resyncs || 0) === r0 + 1, "epoch change did not resync");
    console.log("8 song start drops implausible drift; epoch change resyncs: ok");
  }

  // 9. (0.5.0) global re-anchor budget: at most 3 audible (forced-seek) re-anchors per 5 min, across
  //    all reasons; then soft ones with doubling backoff; reloads always allowed; forgiven after a quiet window
  {
    const a = stubAudio(); const c = mkClient(a);
    T = 0; const audible = [];
    for (const r of ["stuck-error", "rates-pinned", "one-sided", "clock-step", "ctx-jump"]) { T += 11000; c.reanchorPending = false; c._reanchor(r); audible.push(c.reanchorPending); }
    check(audible.join() === "true,true,true,false,false", "budget: audible pattern " + audible.join());
    check(c.stats.wdSuppressed === 2 && c.stats.reanchors === 5, "budget: suppressed count " + c.stats.wdSuppressed);
    const d = c.diagnostics();
    check(d.wdBudgetLeft === 0 && d.wdBackoffS > 0 && /\(soft\)/.test(d.wdWhy), "budget not in diagnostics " + JSON.stringify({ l: d.wdBudgetLeft, b: d.wdBackoffS, w: d.wdWhy }));
    const src0 = a.srcSets; T += 11000; c._reanchor("load-stuck", { reload: true });
    check(c.loadedFile === null && c.stats.wdSuppressed === 2, "budget: reload was suppressed");
    T += 301000; c.reanchorPending = false; c._reanchor("stuck-error");
    check(c.reanchorPending === true, "budget: not restored after a quiet window");
    console.log(`9 re-anchor budget: audible ${audible.join(",")}, soft ${c.stats.wdSuppressed}, reload bypasses, restored after window: ok`);
  }
  // 10. (0.5.0) phone clock: weighted regression (offset + skew) vs the old lowest-RTT-wins, on a
  //     simulated Wi-Fi link (rtt 8-60 ms, asymmetric) with the server clock running +150 ppm fast
  {
    const { ClockSync } = require("../www/sync-engine.js");
    const r = (() => { let x = 99; return () => ((x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();
    const srv = (t) => 5000 + t * (1 + 150e-6);
    const cs = new ClockSync(32, { maxAgeMs: 60000 });
    let best = null; const oldWin = []; const eNew = [], eOld = [];
    for (let t = 0; t < 180000; t += 2000) {
      const up = 4 + r() * (r() < 0.3 ? 50 : 6), dn = 4 + r() * (r() < 0.3 ? 50 : 6), hold = 0.2;
      const c0 = t, s = srv(t + up), rr = s + hold, c1 = t + up + hold + dn;
      cs.add(c0, s, rr, c1);
      const rtt = (c1 - c0) - (rr - s), off = ((s - c0) + (rr - c1)) / 2;
      oldWin.push({ rtt, off, t: c1 }); while (oldWin.length > 12 || c1 - oldWin[0].t > 30000) oldWin.shift();
      best = oldWin.reduce((m, x) => (x.rtt < m.rtt ? x : m));
      if (t > 30000) for (const q of [500, 1000, 1999]) { const tt = c1 + q, truth = srv(tt) - tt; eNew.push(Math.abs(cs.offsetAt(tt) - truth)); eOld.push(Math.abs(best.off - truth)); }
    }
    const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor(p * a.length)];
    console.log(`10 phone clock, simulated: |offset error| p50/p95 regression ${pct(eNew, .5).toFixed(2)}/${pct(eNew, .95).toFixed(2)} ms vs lowest-RTT ${pct(eOld, .5).toFixed(2)}/${pct(eOld, .95).toFixed(2)} ms, skew ${cs.skewPpm.toFixed(0)} ppm (true 150), ±${cs.uncMs.toFixed(2)} ms`);
    check(Math.abs(cs.skewPpm - 150) < 40, "skew not estimated");
    check(pct(eNew, .95) < pct(eOld, .95), "regression not better than lowest-RTT at p95");
    check(cs.uncMs > 0 && cs.uncMs < 10, "uncertainty implausible");
  }

  console.log(ok ? "\nRESULT: PASS" : "\nRESULT: FAIL");
  process.exit(ok ? 0 : 1);
})();

// ---- tiny stand-ins for the unit-style cases ----
function stubAudio(o = {}) {
  const a = {
    _ready: !o.neverReady, readyState: 0, duration: 300, paused: true, _t: 0, playbackRate: 1, srcSets: 0, prefetches: 0,
    get seeking() { return !!o.seekingForever && !this.paused; },
    set src(v) { this.srcSets++; this.readyState = this._ready ? 4 : 0; this._src = v; this.paused = true; },
    get src() { return this._src; },
    get currentTime() { return this._t + (this.paused ? 0 : (T - this._at) / 1000); },
    set currentTime(x) { this._t = x; this._at = T; },
    load() { this.readyState = this._ready ? 4 : 0; }, play() { this.paused = false; this._at = T; return Promise.resolve(); }, pause() { this.paused = true; },
    prefetch() { a.prefetches++; },
  };
  return a;
}
function mkClient(audio) {
  const c = new PhoneSyncClient({ wsUrl: "x", audio, now: () => T, WebSocketImpl: function () {}, audioBase: "/audio/" });
  c.ws = { readyState: 1, send() {} }; c._schedulePing = () => {};
  c.clock.offset = 0; c.state = { t: "state", epoch: 1, file: "song.mp3", playing: true, pos: 0, at: 0, cb: 0, rate: 1 };
  return c;
}
function tickN(c, n) { for (let i = 0; i < n; i++) { c.state.cb = T; c._tick(); } }
