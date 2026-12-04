#!/usr/bin/env node
/*
 * 0.6.9: ONE effective compensation controller in the player (automatic vs calibrated mode), ALL SIMULATED (fake clock + AudioContext).
 * Reproduces the review's three scenarios with a physical output latency fixed at 300 ms while the browser's claim moves:
 *   claim 135 -> 300, claim 300 -> 135 (and 135 -> 300 with the by-ear verified total 300).
 * Calibrated mode must hold the verified TOTAL (sound error ~0, no seek) whatever the claim does; automatic mode follows the claim as before.
 * Also: claim changes are logged as HELD / FOLLOWED, a real route change leaves calibrated mode, the by-ear change folds into the total
 * without moving the sound, and the search window of the beep detector covers every residual the decision accepts.
 */
"use strict";
const { PhoneSyncClient } = require("../www/sync-engine.js");
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { FakeCtx, FakeEl } = require("./fake-webaudio.js");
const X = require("../www/calibrate.js");
const { TimingLog } = require("../www/timing-log.js");

let T = 0;
const rnd = (() => { let s = 4242; return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();
const okFetch = () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) });
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await null; };
let fails = 0; const check = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

function mk(trueLatSec = 0.3) {
  T = 0;
  const ctx = new FakeCtx({ T: () => T, rnd, latencySec: trueLatSec });
  const p = new WebAudioPlayer({ ctx, el: new FakeEl(), fetch: okFetch, now: () => T });
  const c = new PhoneSyncClient({ wsUrl: "x", audio: p, now: () => T, WebSocketImpl: function () {}, audioBase: "/audio/" });
  c.ws = { readyState: 1, send() {} }; c.clock.offset = 0;
  p.onRecover = () => c.resync();
  c.state = { t: "state", epoch: 1, file: "song.mp3", playing: true, pos: 0, at: 0, cb: 0, rate: 1 };
  // the browser's CLAIM: getOutputTimestamp reports a contextTime that is `mis` s later than the truth, i.e. a claim `mis` s too small
  let mis = 0; const ots = ctx.getOutputTimestamp.bind(ctx);
  ctx.getOutputTimestamp = () => { const r = ots(); r.contextTime += mis; return r; };
  return { ctx, p, c, setClaimMs: (ms) => { mis = (trueLatSec * 1000 - ms) / 1000; } };
}
async function drive(env, seconds, events, sample) {
  const { c } = env;
  for (let ms = 0; ms <= seconds * 1000; ms += 10) {
    T = ms; c.state.cb = T;
    for (const e of events || []) if (!e.done && ms >= e.at) { e.done = true; e.fn(); }
    if (ms % c.o.tickMs === 0) { c._tick(); await tick(); }
    if (sample && ms % 50 === 0) sample(ms);
  }
}
const evs = (p, into) => () => { for (const e of p.drainLatEvents()) into.push(e); };

(async () => {
  console.log("physical output latency 300 ms; the claim is what Chrome says");
  const results = [];
  // scenario: [name, startClaim, laterClaim, verifiedTotal|null]
  for (const [name, c0, c1, ver] of [
    ["review 1: claim 135 -> 300, automatic", 135, 300, null],
    ["review 2: claim 300 -> 135, automatic (follows Chrome: the known weakness)", 300, 135, null],
    ["review 3: claim 135 -> 300, verified total 300 (calibrated)", 135, 300, 300],
    ["claim 300 -> 135, verified total 300 (calibrated)", 300, 135, 300],
    ["claim 300 -> 135 -> 300 -> 80, verified total 300 (calibrated)", 300, 135, 300],
  ]) {
    const env = mk(); env.setClaimMs(c0);
    // The by-ear flow: while the claim is c0 the user dials in the missing part (300 - c0) and taps "Sounds right"
    // (the page folds the change into the verified total and sets the engine offset back to 0; the sound must not move).
    if (ver != null) env.c.setUserOffsetMs(ver - c0);
    await env.p.unlock();
    const log = [], drain = evs(env.p, log);
    let totalUsed = null, seeksAtSwitch = null, errBefore = [], errAfter = [], errFold = [];
    await drive(env, 150, [
      { at: 40000, fn: () => { if (ver != null) { const applied = env.p.audibleLatency * 1000; totalUsed = Math.round(applied + (ver - c0)); env.p.setVerifiedMs(totalUsed, "Sounds right"); env.c.setUserOffsetMs(0); } } },
      { at: 70000, fn: () => { seeksAtSwitch = env.c.stats.seeks; env.setClaimMs(c1); } },
      { at: 100000, fn: () => { if (name.includes("-> 135 -> 300")) env.setClaimMs(300); } },
      { at: 125000, fn: () => { if (name.includes("-> 135 -> 300")) env.setClaimMs(80); } },
    ], (ms) => {
      const a = env.ctx.audible(); if (a == null) return; const e = (a - ms / 1000) * 1000;
      if (ms > 25000 && ms < 39000) errBefore.push(e); if (ms > 45000 && ms < 69000) errFold.push(e); if (ms > 100000) errAfter.push(e);
      if (ms % 1000 === 0) drain();
    });
    drain();
    const eb = med(errBefore), ef = med(errFold), ea = med(errAfter), seeks = env.c.stats.seeks - seeksAtSwitch;
    const held = log.filter((l) => /HELD/.test(l)).length, followed = log.filter((l) => /FOLLOWED/.test(l)).length;
    results.push({ name, eb, ef, ea });
    console.log(`  ${name}\n     mode ${env.p.mode}, sound error before ${eb.toFixed(0)} ms, after the verify step ${ef.toFixed(0)} ms, after the claim moved ${ea.toFixed(0)} ms (max |err| after ${Math.max(...errAfter.map(Math.abs)).toFixed(0)}), seeks after the claim moved ${seeks}, log: ${held} HELD / ${followed} FOLLOWED`);
    if (ver != null) {
      check(Math.abs(ef) < 25, name + ": verifying does not move the sound (" + ef.toFixed(0) + " ms)");
      check(Math.abs(ea) < 25 && Math.max(...errAfter.map(Math.abs)) < 40, name + ": error stays ~0 after Chrome's claim moves (" + ea.toFixed(0) + " ms)");
      check(seeks === 0, name + ": the claim change causes no seek (" + seeks + ")");
      check(held >= 1 && followed === 0 && env.p.mode === "calibrated", name + ": logged as HELD by the verified total (" + held + " HELD, " + followed + " FOLLOWED)");
      check(totalUsed != null && Math.abs(totalUsed - 300) <= 5 && Math.abs(env.p.audibleLatency * 1000 - totalUsed) < 0.01, name + ": applied latency is exactly the verified total " + totalUsed + " ms (what the by-ear step measured: claim + change; the claim reads a few ms off the truth) (" + (env.p.audibleLatency * 1000).toFixed(2) + ")");
    } else {
      check(followed >= 1 && held === 0 && env.p.mode === "automatic", name + ": logged as FOLLOWED (" + followed + " FOLLOWED)");
      if (c1 === 300) check(Math.abs(ea) < 25, name + ": automatic mode follows the claim and ends in sync (" + ea.toFixed(0) + ")");
      else check(Math.abs(Math.abs(ea) - 165) < 25, name + ": automatic mode follows a wrong claim: ~165 ms off (" + ea.toFixed(0) + "), exactly what calibrated mode prevents");
    }
  }

  // an undisturbed session: calibrated at the right total = same sound as automatic with a correct claim (no side effect of the mode itself)
  {
    const env = mk(); env.setClaimMs(300); await env.p.unlock(); const errs = [];
    await drive(env, 60, [{ at: 20000, fn: () => { env.p.setVerifiedMs(300, "test"); } }], (ms) => { const a = env.ctx.audible(); if (a != null && ms > 25000) errs.push((a - ms / 1000) * 1000); });
    check(Math.abs(med(errs)) < 15, "calibrated mode with a claim that agrees: in sync (" + med(errs).toFixed(1) + " ms)");
  }
  // a manual change on top of the verified total moves the sound by exactly that much (taps still work in calibrated mode)
  {
    const env = mk(); env.setClaimMs(135); await env.p.unlock(); env.p.setVerifiedMs(300, "test"); const errs = [];
    // user offset +20 ("plays earlier"): the engine aims at show + 20 ms, so the sound is 20 ms ahead of the show
    await drive(env, 60, [{ at: 30000, fn: () => env.c.setUserOffsetMs(20) }], (ms) => { const a = env.ctx.audible(); if (a != null && ms > 40000) errs.push((a - ms / 1000) * 1000); });
    check(Math.abs(med(errs) - 20) < 15, "a +20 ms change on top of the verified total plays 20 ms earlier (" + med(errs).toFixed(1) + " ms)");
  }
  // leaving calibrated mode (real route change / reset): back to the browser's claim
  {
    const env = mk(); env.setClaimMs(300); await env.p.unlock(); const log = [];
    await drive(env, 40, [{ at: 10000, fn: () => env.p.setVerifiedMs(250, "test") }, { at: 25000, fn: () => env.p.releaseVerified("real route change") }], (ms) => { if (ms % 1000 === 0) for (const e of env.p.drainLatEvents()) log.push(e); });
    check(env.p.mode === "automatic" && Math.abs(env.p.audibleLatency * 1000 - 300) < 15 && log.some((l) => /calibrated mode left \(real route change\)/.test(l)), "releaseVerified returns to automatic and the claim applies again (" + (env.p.audibleLatency * 1000).toFixed(0) + " ms), logged");
  }
  // timing log lines show mode, verified total, browser claim and the derived residual
  {
    const L = new TimingLog({ now: () => 0 });
    L.sample({ state: "running", claimMs: 300, browserClaimMs: 135, mode: "calibrated", verMs: 300 }, { err: 0 }, { userOffsetMs: 0, residMs: 165 });
    const t = L.text("h");
    check(/APPLIED 300 mode calibrated verified 300 browser-claim 135 residual 165 user 0/.test(t), "timing log line: mode, verified total, browser claim, derived residual (" + (t.split("\n")[2] || "").slice(0, 110) + ")");
  }
  // detector search window vs accepted limits (claim 3)
  {
    const L = X.LIMITS, fs = 48000;
    const w = X.searchWindowMs(25), wm = X.searchWindowMs(360);
    const good = { ok: true, trainZ: 99, nBursts: 8, spreadMs: 0.5 }, dIn = X.decideOwn(Object.assign({ rawMs: -560 }, good), { lInMs: 25, lInSource: "measured", btLikely: true, claimMs: 300, baselineOk: true }), dOut = X.decideOwn(Object.assign({ rawMs: -640 }, good), { lInMs: 25, lInSource: "measured", btLikely: true, claimMs: 300, baselineOk: true });
    check(L.minMs === -600 && dIn.offsetMs === -585 && dOut.offsetMs == null && /outside what is plausible/.test(dOut.reasons.join(" ")), "one shared limit set (minMs " + L.minMs + ", maxMs " + L.maxMs + ") feeds decideOwn: -585 accepted, -665 refused as implausible");
    check(w.loMs <= L.minMs + 25 - L.marginMs + 1e-9 && w.loMs <= -300, "search starts " + Math.round(-w.loMs) + " ms before the claim (mic delay 25 ms): every accepted residual down to " + L.minMs + " ms is inside");
    check(wm.loMs > w.loMs && wm.loMs <= L.minMs + 360 - L.marginMs, "a slower microphone (360 ms) moves the window later: starts " + Math.round(-wm.loMs) + " ms before the claim");
    // a recording where the beeps arrive 450 ms BEFORE the claim (residual -475 with a 25 ms microphone): the 0.6.8 window (claim - 300 ms) was blind to it
    const tr = X.makeTrain(fs); const claimIdx = Math.round(1.2 * fs), arrive = claimIdx - Math.round(0.45 * fs);
    let a = 7; const r = () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; };
    const rec = new Float32Array(tr.length + fs * 3); tr.starts.forEach((s) => { for (let i = 0; i < tr.chirpLen; i++) rec[s + arrive + i] += tr.chirp[i] * 0.3; }); for (let i = 0; i < rec.length; i++) rec[i] += (r() - 0.5) * 0.02;
    const old = X.locateTrain(rec, fs, tr, { searchLo: Math.max(0, claimIdx - 0.3 * fs), searchHi: claimIdx + 2.0 * fs });
    const neu = X.locateTrain(rec, fs, tr, { searchLo: Math.max(0, claimIdx + w.loMs / 1000 * fs), searchHi: claimIdx + w.hiMs / 1000 * fs });
    const rawMs = neu.ok ? (neu.lagSamples - claimIdx) / fs * 1000 : null;
    check(!old.ok, "0.6.8 window (300 ms before the claim): beeps 450 ms early are not found (" + (old.ok ? "found?!" : (old.reasons && old.reasons[0] || "refused")) + ")");
    check(neu.ok && Math.abs(rawMs - -450) < 3, "0.6.9 window: found, raw " + (rawMs == null ? "-" : rawMs.toFixed(1)) + " ms");
    const dec = X.decideOwn(Object.assign({ rawMs }, neu), { lInMs: 25, lInSource: "measured", btLikely: true, claimMs: 300, baselineOk: true });
    check(dec.level !== "low" && Math.abs(dec.offsetMs - -475) < 4, "...and the decision accepts the -475 ms residual (" + dec.offsetMs + ", level " + dec.level + ")");
  }
  console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS");
  process.exit(fails ? 1 : 0);
})();
