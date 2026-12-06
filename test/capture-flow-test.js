#!/usr/bin/env node
/*
 * 0.6.11: the capture-timestamp decision with Bill's real numbers (Android 10 / Chrome 158, Bluetooth speaker), and the player's "claim before the mic".
 *   speaker loop 38 ms, Bluetooth loop 332 ms -> differential 294 ms; Chrome's claim during the Bluetooth run (mic open) was 8 ms (call mode: nonsense),
 *   the claim from normal playback about 300-317 ms.
 * Part A: XLCal.decideCapture.  Part B: WebAudioPlayer.preMicClaim / holdForMic with a fake clock: opening the mic must not move the music, and
 * the claim read before the mic is what Auto-sync compares with.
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

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const BASE = { loopMs: 38, claimMs: 30, graphLoopMs: 159 };
const BT = (o) => Object.assign({ readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8, graphLoopMs: 484 }, { signal: "noise500", loopMs: 333, nBursts: 8, graphLoopMs: 485 }], base: BASE, preClaim: { ms: 305, stable: true, src: "playback" }, needTwoSignals: true, callShiftMs: -290 }, o || {});

console.log("A. decideCapture with Bill's numbers");
{
  const r = X.decideCapture(BT());
  check(r.ok && near(r.differentialMs, 294, 1.1), "BT loop 332.5 - speaker loop 38 = differential " + (r.differentialMs && r.differentialMs.toFixed(1)) + " ms (294)");
  check(near(r.totalMs, 324.5, 0.1), "total = differential + the speaker's own claim 30 = " + (r.totalMs && r.totalMs.toFixed(1)));
  check(r.action === "confirmed" && near(r.claimDiffMs, 19.5, 0.1), "Chrome's claim before the mic 305 is " + (r.claimDiffMs && r.claimDiffMs.toFixed(1)) + " ms from it (< 25): confirmed, nothing changes");
  check(r.level === "high" && r.callMode === true, "level " + r.level + ", call mode noted (claim fell 290 ms while the mic was open)");
  check(r.crossCheck && r.crossCheck.consistent && near(r.crossCheck.graphDifferentialMs, 325.5, 0.1), "graph-clock cross-check differential " + (r.crossCheck && r.crossCheck.graphDifferentialMs) + " ms is within 50 ms of the capture differential (the 31 ms the review saw)");
  const noBaseClaim = X.decideCapture(BT({ base: { loopMs: 38, graphLoopMs: 159 } }));
  check(noBaseClaim.ok && near(noBaseClaim.totalMs, 294.5, 0.1) && noBaseClaim.action === "confirmed" && /differential alone/.test(noBaseClaim.reasons.join(" ")), "without a recorded speaker claim the total is the differential alone (294.5), and it says so");
  for (const pc of [135, 190, 450]) { const x = X.decideCapture(BT({ preClaim: { ms: pc, stable: true, src: "playback" } })); check(x.ok && x.action === "apply" && near(x.applyTotalMs, 325, 1) , "Chrome said " + pc + " ms: " + Math.round(x.claimDiffMs) + " ms apart -> APPLY the measured total " + x.applyTotalMs); }
  for (const [pc, act] of [[300, "confirmed"], [349, "confirmed"], [350, "apply"], [351, "apply"]]) { const x = X.decideCapture(BT({ preClaim: { ms: pc, stable: true } })); check(x.action === act, "claim " + pc + " vs total 324.5 -> " + x.action + " (the 25 ms rule)"); }
  const nop = X.decideCapture(BT({ preClaim: null }));
  check(nop.ok && nop.action === "apply" && nop.level === "ok" && /no claim from normal playback/.test(nop.reasons.join(" ")), "no claim from playback: the measured total is applied at 'ok', and the reason says why");
  const unstable = X.decideCapture(BT({ preClaim: { ms: 305, stable: false, rangeMs: 120 } })); check(unstable.level === "ok" && /not steady/.test(unstable.reasons.join(" ")), "an unsteady claim before the mic lowers the level to ok");
}
console.log("   refusals");
{
  let r = X.decideCapture(BT({ readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8 }, { signal: "noise500", loopMs: 372, nBursts: 8 }] }));
  check(!r.ok && /disagree/.test(r.reasons[0]) && r.action === "none", "two signals 40 ms apart: refused (" + r.reasons[0].slice(0, 70) + ")");
  r = X.decideCapture(BT({ readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8 }, { signal: "sweep400", loopMs: 333, nBursts: 8 }] }));
  check(!r.ok && /DIFFERENT test signals/.test(r.reasons[0]), "the same signal twice does not count as two signals");
  r = X.decideCapture(BT({ readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8 }, { signal: "noise500", loopMs: 333, nBursts: 4 }] }));
  check(!r.ok && /only one clean/.test(r.reasons[0]), "a reading with only 4 of 8 beeps is ignored");
  r = X.decideCapture(BT({ needTwoSignals: false, readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8 }, { signal: "sweep400", loopMs: 333, nBursts: 8 }] })); check(r.ok, "an explicitly chosen single signal may agree with itself");
  r = X.decideCapture(BT({ base: null })); check(!r.ok && r.needBaseline, "no speaker baseline: ask for the one-time setup");
  r = X.decideCapture(BT({ base: { loopMs: 520, claimMs: 30 } })); check(!r.ok && r.needBaseline && /too long/.test(r.reasons[0]), "a 520 ms 'speaker' baseline (measured on Bluetooth by mistake) is refused");
  r = X.decideCapture(BT({ readings: [{ signal: "sweep400", loopMs: 1100, nBursts: 8 }, { signal: "noise500", loopMs: 1101, nBursts: 8 }], base: { loopMs: 38, claimMs: 30 } })); check(!r.ok && /plausible/.test(r.reasons.join(" ")), "a 1.1 s total is not plausible");
  r = X.decideCapture(BT({ readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8, graphLoopMs: 700 }, { signal: "noise500", loopMs: 333, nBursts: 8, graphLoopMs: 701 }] }));
  check(r.ok && r.level === "ok" && r.crossCheck.consistent === false && /capture-timestamp value is used/.test(r.reasons.join(" ")), "graph detector far off: the capture value is still used, level drops to ok, reason given");
  r = X.decideCapture(BT({ readings: [{ signal: "sweep400", loopMs: 300, nBursts: 7 }, { signal: "noise500", loopMs: 306, nBursts: 8 }] })); check(r.ok && r.level === "ok", "readings 6 ms apart: ok, not high (>5 ms)");
  r = X.decideCapture(BT({ readings: [{ signal: "sweep400", loopMs: 40, nBursts: 8 }, { signal: "noise500", loopMs: 41, nBursts: 8 }], preClaim: { ms: 30, stable: true } }));
  check(r.ok && r.action === "confirmed" && near(r.differentialMs, 2.5, 0.1), "measured on the phone speaker itself against its own baseline: differential ~0, confirmed");
  // the speaker baseline run uses the same pair picker
  const q = X.pickCapturePair([{ signal: "sweep400", loopMs: 39, nBursts: 8 }, { signal: "noise500", loopMs: 38, nBursts: 8 }, { signal: "sweep400", loopMs: 70, nBursts: 8 }], true); check(q.pair && q.pair.d === 1, "pickCapturePair finds the closest pair from different signals");
}

console.log("B. the player: the claim before the mic, and the mic-open hold");
const events = [];
async function scenario(name, opts) {
  const env = mk(0.3); env.setClaimMs(300); await env.p.unlock();
  const log = [], drain = evs(env.p, log); let pre = null, preAfter = "unset", errHold = [], errBefore = [], errAfter = [], seeks0 = 0, hasFollow = 0;
  await drive(env, 90, [
    { at: 30000, fn: () => { pre = env.p.preMicClaim(); seeks0 = env.c.stats.seeks; if (opts.verify != null) env.p.setVerifiedMs(opts.verify, "test"); if (opts.hold) env.p.holdForMic(true); env.setClaimMs(8); } },     // the mic opens: Chrome's claim falls to 8
    { at: 55000, fn: () => { if (opts.hold) env.p.holdForMic(false); preAfter = env.p.preMicClaim(); env.setClaimMs(300); } },                                                   // the mic closes, the link is back
  ], (ms) => { const a = env.ctx.audible(); if (a == null) return; const e = (a - ms / 1000) * 1000; if (ms > 20000 && ms < 30000) errBefore.push(e); if (ms > 40000 && ms < 54000) errHold.push(e); if (ms > 75000) errAfter.push(e); if (ms % 1000 === 0) drain(); });
  drain(); return { env, pre, preAfter, errBefore, errHold, errAfter, seeks: env.c.stats.seeks - seeks0, log };
}
{
  const r = await scenario("held", { hold: true });
  check(r.pre && near(r.pre.ms, 300, 6) && r.pre.stable && r.pre.n >= 8, "preMicClaim from playback: " + JSON.stringify(r.pre));
  check(Math.abs(med(r.errHold)) < 25 && Math.max(...r.errHold.map(Math.abs)) < 40, "mic open, Chrome says 8 ms: the sound stays in sync (median error " + med(r.errHold).toFixed(1) + " ms)");
  check(r.seeks === 0, "no seek while the mic is open (" + r.seeks + ")");
  check(r.log.some((l) => /microphone opening: applied latency held at (298|299|300)/.test(l)) && r.log.some((l) => /microphone closed/.test(l)) && !r.log.some((l) => /FOLLOWED/.test(l)), "logged: held at the claim before the mic; no FOLLOWED event");
  check(r.preAfter === null, "after the mic closes the claim ring starts afresh (nothing from call mode can be mistaken for a pre-mic claim)");
  check(Math.abs(med(r.errAfter)) < 25, "after the mic closed the sound is in sync (" + med(r.errAfter).toFixed(1) + " ms)");
}
{
  const r = await scenario("control", { hold: false });
  check(Math.abs(Math.abs(med(r.errHold)) - 292) < 30, "control, no hold: automatic mode follows Chrome's call-mode claim and the sound is ~292 ms off (" + med(r.errHold).toFixed(0) + " ms): exactly what the hold prevents");
}
{
  const r = await scenario("calibrated", { hold: true, verify: 324 });
  check(Math.abs(med(r.errHold)) < 30 && r.env.p.mode === "calibrated" && near(r.env.p.verifiedMs, 324, 0.01), "calibrated mode: the verified 324 ms is held through the mic window too (mode " + r.env.p.mode + ")");
}
{
  const env = mk(0.3); await env.p.unlock(); let early = "unset", mixed = "unset", late = "unset";
  env.setClaimMs(300);
  await drive(env, 50, [{ at: 400, fn: () => { early = env.p.preMicClaim(); } }, { at: 12000, fn: () => env.setClaimMs(135) }, { at: 16000, fn: () => { mixed = env.p.preMicClaim(); } }, { at: 45000, fn: () => { late = env.p.preMicClaim(); } }], () => {});
  check(early === null, "before 8 reads exist there is no pre-mic claim (null), so Auto-sync falls back to the route probe");
  check(mixed && mixed.stable && Math.abs(mixed.ms - 300) < 10, "a claim that moved 300 -> 135 only 4 s ago is not believed yet: the pre-mic claim is still the held " + (mixed && mixed.ms.toFixed(0)) + " ms (0.6.11 robust claim)");
  check(late && Math.abs(late.ms - 135) < 12, "after it persists > 10 s the pre-mic claim follows to " + (late && late.ms.toFixed(0)) + " ms");
}

console.log("C. the robust automatic-mode claim (Bill's BT log: 281 <-> 310 flicker, a 21 ms read after resume, a 305 -> 339 blip)");
{
  // direct driving of audibleCtxTime with the fake clock: one read per 100 ms; the browser's claim is whatever claimAt(t) says (true latency 300 ms)
  const mkc = (claimAt) => { T = 0; const ctx = new FakeCtx({ T: () => T, rnd, latencySec: 0.3 }); const p = new WebAudioPlayer({ ctx, el: new FakeEl(), fetch: okFetch, now: () => T }); const ots = ctx.getOutputTimestamp.bind(ctx);
    ctx.getOutputTimestamp = () => { const r = ots(), c = claimAt(T); r.contextTime += (300 - c) / 1000; return r; }; return { ctx, p }; };
  const run = (e, from, to, applied, log) => { for (let ms = from; ms < to; ms += 100) { T = ms; e.p.audibleCtxTime(); if (applied) applied.push([ms, e.p.audibleLatency * 1000]); } if (log) for (const l of e.p.drainLatEvents()) log.push(l); };
  const flick = (t) => [281, 310, 310, 318, 296, 310][Math.floor(t / 2000) % 6];   // changes every 2 s, median ~310
  // 1. flicker
  {
    const e = mkc(flick), ap = [], log = []; run(e, 0, 120000, ap, log);
    const v = ap.filter((x) => x[0] > 30000).map((x) => x[1]), range = Math.max(...v) - Math.min(...v);
    check(range < 12, "claim flickering 281-318 ms every 2 s: the applied latency stays within " + range.toFixed(1) + " ms (raw range 37 ms), median " + med(v).toFixed(0));
    check(!log.some((l) => /FOLLOWED/.test(l)) && e.p.latSteps === 0 && e.p._latStep === false, "flicker is never followed as a step (no re-anchor / seek)");
    const early = ap.filter((x) => x[0] > 1000 && x[0] < 9000).map((x) => x[1]); check(Math.max(...early) - Math.min(...early) < 20, "even in the first 9 s of a cold start the applied value moves by less than " + (Math.max(...early) - Math.min(...early)).toFixed(0) + " ms");
  }
  // 2. the 21 ms read right after a resume, and a lone 21 ms read in the middle of playback
  {
    const e = mkc((t) => (t >= 60000 && t < 60300 ? 21 : t >= 80000 && t < 80100 ? 21 : t >= 60300 ? 315 : 309)), ap = [], log = [];
    run(e, 0, 59900, ap, log); const before = e.p.audibleLatency * 1000;
    e.p.releaseLock("audio clock jump");                                                           // the page was hidden, came back, and the audio clock jumped
    run(e, 59900, 61000, ap, log); const during = ap.filter((x) => x[0] >= 59900).map((x) => x[1]);
    check(Math.min(...during) > before - 4 && Math.max(...during) < before + 6, "21 ms reads after a clock jump / resume are ignored: applied stays " + before.toFixed(0) + " ms (min " + Math.min(...during).toFixed(0) + ")");
    run(e, 61000, 100000, ap, log);
    check(log.some((l) => /distrusted for 3 s \(audio clock jump\)/.test(l)) && log.some((l) => /ignored \d+ claim reads in the 3 s after audio clock jump/.test(l)), "logged: distrusted for 3 s, N reads ignored");
    const mid = ap.filter((x) => x[0] >= 80000 && x[0] < 81000).map((x) => x[1]);
    check(Math.min(...mid) > before - 5 && log.some((l) => /ignored a claim read of \d+ ms: large downward outlier/.test(l)), "a lone 21 ms downward outlier outside any disturbance is ignored and logged (min applied " + Math.min(...mid).toFixed(0) + ")");
    check(e.p.claimIgnored >= 4, "ignored reads are counted (" + e.p.claimIgnored + ")");
  }
  // 3. a blip 305 -> 339 for 6 s is not followed; a persistent step is, but only after > 10 s, and not with a jump
  {
    const e = mkc((t) => (t >= 50000 && t < 56000 ? 339 : 305)), ap = [], log = []; run(e, 0, 90000, ap, log);
    check(!log.some((l) => /FOLLOWED/.test(l)) && Math.max(...ap.filter((x) => x[0] > 20000).map((x) => x[1])) < 312, "a 6 s blip to 339 ms is not followed (max applied " + Math.max(...ap.filter((x) => x[0] > 20000).map((x) => x[1])).toFixed(0) + ")");
  }
  {
    const e = mkc((t) => (t >= 50000 ? 345 : 305)), ap = [], log = []; run(e, 0, 120000, ap, log);
    const at = (s) => ap.find((x) => x[0] >= s * 1000)[1], ev = log.find((l) => /FOLLOWED/.test(l));
    check(at(55) < 312 && at(110) > 340, "a step to 345 ms that persists IS followed: applied " + at(55).toFixed(0) + " at +5 s, " + at(110).toFixed(0) + " at +60 s");
    check(!!ev && /stayed there for 10 s/.test(ev), "logged as FOLLOWED after it stayed for 10 s: " + (ev || "none").slice(0, 90));
  }
  // 4. song start uses the held smoothed claim, not the instantaneous read
  {
    let phase = 0; const e = mkc((t) => (t >= 40000 && t < 40200 ? 282 : t >= 40200 ? 308 : flick(t))), ap = [], log = [];
    run(e, 0, 30000, ap, log); const held = e.p.audibleLatency * 1000;   // ... then a pause between songs: no reads for 10 s
    T = 40000; e.p.audibleCtxTime(); const first = e.p.audibleLatency * 1000;
    check(Math.abs(first - held) < 6 && first > 290, "the first read of the next song (instantaneous 282 ms) uses the held claim " + held.toFixed(0) + " ms (applied " + first.toFixed(0) + ")");
  }
  // 5. a real change of route (speaker unplugged: reads stay < 100 ms) is accepted after 10 s
  {
    const e = mkc((t) => (t >= 40000 ? 40 : 309)), ap = [], log = []; run(e, 0, 70000, ap, log);
    check(ap.find((x) => x[0] >= 45000)[1] > 300 && ap[ap.length - 1][1] < 60 && log.some((l) => /large downward change persisted for 10 s/.test(l)), "large downward change for 10 s: accepted as a new claim (applied " + ap[ap.length - 1][1].toFixed(0) + " ms at the end)");
  }
  // 6. calibrated mode is unaffected: the verified total is held through all of it
  {
    const e = mkc(flick), ap = []; e.p.setVerifiedMs(324, "test"); run(e, 0, 40000, ap, []); check(ap.every((x) => Math.abs(x[1] - 324) < 0.01), "calibrated: the applied latency is exactly the verified 324 ms throughout the flicker");
  }
}
console.log(fails ? "\n" + fails + " FAILED" : "\nRESULT: PASS"); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });

{
 const q=X.decideCapture({readings:[{signal:"sweep400",loopMs:1031.3,nBursts:8},{signal:"noise500",loopMs:1032.9,nBursts:8}],base:{loopMs:31.3,claimMs:3.4},preClaim:{ms:9,stable:true},needTwoSignals:true});
 check(q.ok && q.applyTotalMs===1004,"real F-550 capture total above old 700 ms limit");
}
