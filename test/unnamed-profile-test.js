// 0.6.12: verified totals for UNNAMED outputs (Bill's Bluetooth speaker: Chrome gives it no name, claims ~150 ms, the truth by ear is 223 ms),
// the same-route-class rule for Auto-sync's comparison, and the stable smoothed claim the restore waits for.
"use strict";
const { AutoSync } = require("../www/auto-sync.js");
const X = require("../www/calibrate.js");
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { FakeCtx, FakeEl } = require("./fake-webaudio.js");
let fails = 0; const check = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
const mem = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; };
const fp = (claimMs, cls) => ({ cls: cls || (claimMs >= 90 ? "bt" : "local"), claimMs, ch: 2, sr: 48000, baseMs: 10, label: null, groupId: null });

console.log("A. Bill's case: verify 223 ms at Chrome's smoothed claim 155 ms, then refresh");
{
  const st = mem(); AutoSync.saveUnnamed(AutoSync.addUnnamed([], fp(155), 223, 1000), st);
  const list = AutoSync.loadUnnamed(st);
  check(list.length === 1 && list[0].totalMs === 223 && list[0].claimMs === 155 && list[0].cls === "bt", "stored: total 223, claim 155, class bt");
  let m = AutoSync.matchUnnamed(list, fp(150)); check(m.action === "restore" && m.profile.totalMs === 223, "refresh, claim 150 (5 ms off): RESTORE 223 automatically");
  m = AutoSync.matchUnnamed(list, fp(178)); check(m.action === "restore", "claim 178 (23 ms off): still restore");
  m = AutoSync.matchUnnamed(list, fp(182)); check(m.action === "prompt" && m.profile.totalMs === 223, "claim 182 (27 ms off): only a PROMPT, never applied");
  m = AutoSync.matchUnnamed(list, fp(300)); check(m.action === "prompt" && m.profile.totalMs === 223, "claim 300: prompt 'Same speaker as last time? Use 223 ms'");
  m = AutoSync.matchUnnamed(list, fp(40)); check(m.action === "none", "phone speaker (class local): nothing (" + m.why + ")");
  check(AutoSync.addUnnamed([], fp(40), 30).length === 0, "a phone-speaker verify is never stored as an unnamed profile");
  m = AutoSync.matchUnnamed(list, Object.assign(fp(152), { sr: 44100 })); check(m.action === "none", "different sample rate: not this output (" + m.why + ")");
  m = AutoSync.matchUnnamed(list, Object.assign(fp(152), { label: "JBL Flip" })); check(m.action === "restore", "a label now where none was stored does not block (only two different labels do)");
}
console.log("B. several speakers and cars, newest first, at most 5");
{
  let l = [];
  [[155, 223], [300, 324], [60 + 100, 230], [420, 470], [520, 560], [650, 700]].forEach(([c, t], i) => { l = AutoSync.addUnnamed(l, fp(c), t, 1000 + i); });
  check(l.length === 5 && l[0].claimMs === 650 && !l.some((p) => p.claimMs === 155), "6 stored -> 5 kept, newest first, oldest dropped");
  const m1 = AutoSync.matchUnnamed(l, fp(305)); check(m1.action === "restore" && m1.profile.totalMs === 324, "claim 305 picks the 300 ms speaker (324), not the others");
  const m2 = AutoSync.matchUnnamed(l, fp(165)); check(m2.action === "restore" && m2.profile.totalMs === 230, "claim 165 picks the 160 ms profile (230)");
  l = AutoSync.addUnnamed(l, fp(302), 330, 2000); check(l.length === 5 && l[0].totalMs === 330 && l.filter((p) => Math.abs(p.claimMs - 300) < 25).length === 1, "verifying the same speaker again replaces its profile");
}
console.log("C. Auto-sync compares only with a claim of the same route class");
{
  const readings = [{ signal: "sweep400", loopMs: 457, nBursts: 8 }, { signal: "noise500", loopMs: 458, nBursts: 8 }];
  const base = { loopMs: 282, claimMs: 48 };
  let d = X.decideCapture({ readings, base, preClaim: { ms: 53, stable: true, src: "playback" }, needTwoSignals: true });
  check(d.ok && Math.abs(d.totalMs - 223.5) < 1 && d.claimDiffMs == null && d.preClaimMs == null && /no Chrome Bluetooth reading to compare yet/.test(d.noCompare) && d.action === "apply", "Bill: measured " + d.totalMs + " ms, pre-mic reading 53 ms (speaker): no comparison, applied (" + d.noCompare + ")");
  check(d.level === "ok", "without a same-class comparison the level is 'ok', not 'high'");
  d = X.decideCapture({ readings, base, preClaim: { ms: 155, stable: true, src: "playback" }, needTwoSignals: true });
  check(d.claimDiffMs != null && Math.round(d.claimDiffMs) === 69 && d.action === "apply", "with a Bluetooth reading 155 ms the difference is +" + Math.round(d.claimDiffMs) + " ms (the real ~70)");
}
console.log("C2. the claim after the microphone closed (review): checked before anything is applied");
{
  const readings = [{ signal: "sweep400", loopMs: 457, nBursts: 8 }, { signal: "noise500", loopMs: 458, nBursts: 8 }], base = { loopMs: 282, claimMs: 48 };
  const run = (pre, post) => { const dec = X.decideCapture({ readings, base, preClaim: pre == null ? null : { ms: pre, stable: true, src: "playback" }, needTwoSignals: true }); const R = { ok: dec.ok, capDecision: dec, reasons: [], action: dec.action, postClaim: post == null ? null : { ms: post, n: 30 } }; const logs = []; const a = Object.create(AutoSync.prototype); a.d = { log: (x) => logs.push(x) }; a._log = (x) => logs.push(x); a._checkPostClaim(R); return { R, dec, logs }; };
  let r = run(53, 155); check(r.R.ok && r.dec.action === "apply" && r.dec.compareClaimMs === 155 && Math.round(r.dec.claimDiffMs) === 69 && r.dec.postClaimMs === 155, "Bill: pre-mic 53 (speaker), post-mic 155 (Bluetooth): compared after the mic, +" + Math.round(r.dec.claimDiffMs) + " ms -> apply");
  r = run(53, 210); check(r.R.ok && r.dec.action === "confirmed", "post-mic 210 vs measured 223: within 25 ms -> confirmed, nothing changed");
  r = run(53, 40); check(!r.R.ok && r.R.outputChanged && /phone speaker output/.test(r.R.reasons[0]) && r.logs.some((l) => /NOT applied: output changed/.test(l) && /pre-mic claim n\/a/.test(l)), "post-mic 40 ms (phone speaker) after a Bluetooth measurement: NOT applied, 'output changed' (" + r.R.reasons[0] + ")");
  r = run(155, 210); check(!r.R.ok && r.R.outputChanged && /changed from 155 ms before the test to 210 ms/.test(r.R.reasons[0]), "pre 155, post 210 (> 40 ms apart): NOT applied (" + r.R.reasons[0] + ")");
  r = run(155, 180); check(r.R.ok && r.dec.action === "apply" && r.dec.postClaimMs === 180 && r.dec.compareClaimMs == null, "pre 155, post 180 (25 ms): applied; the comparison stays with the pre-mic claim, the post-mic claim is recorded");
  r = run(155, null); check(r.R.ok && /no fresh Chrome reading/.test(r.R.reasons.join(" ")), "no post-mic reading: applied as before, noted");
}
console.log("D. the stable smoothed claim the restore waits for (flicker 142 <-> 170, distrust window)");
{
  let T = 0; const ctx = new FakeCtx({ T: () => T, rnd: Math.random, latencySec: 0.15 }); const p = new WebAudioPlayer({ ctx, el: new FakeEl(), fetch: () => {}, now: () => T });
  const ots = ctx.getOutputTimestamp.bind(ctx); const claim = (t) => (Math.floor(t / 2000) % 2 ? 170 : 142);
  ctx.getOutputTimestamp = () => { const r = ots(); r.contextTime += (150 - claim(T)) / 1000; return r; };
  let first = null; for (let ms = 0; ms < 30000; ms += 100) { T = ms; p.audibleCtxTime(); if (first == null && p.stableClaim()) first = ms; }
  const sc = p.stableClaim();
  check(first != null && first >= 8000, "no stable claim before 8 s of reads (first at " + first + " ms)");
  check(sc && sc.ms >= 140 && sc.ms <= 172, "flicker 142 <-> 170: the stable claim is one median value " + (sc && sc.ms.toFixed(0)) + " ms");
  const vals = []; for (let ms = 30000; ms < 60000; ms += 100) { T = ms; p.audibleCtxTime(); vals.push(p.stableClaim().ms); }
  check(Math.max(...vals) - Math.min(...vals) <= 30, "and stays put while it flickers (range " + (Math.max(...vals) - Math.min(...vals)).toFixed(0) + " ms)");
  p.noteDisturbance("page back in view"); T = 60100; p.audibleCtxTime(); check(p.stableClaim() === null, "inside the 3 s distrust window after a resume: no stable claim (restore waits)");
  for (let ms = 60100; ms < 64000; ms += 100) { T = ms; p.audibleCtxTime(); } check(!!p.stableClaim(), "after the window it is back");
  const m = AutoSync.matchUnnamed(AutoSync.addUnnamed([], fp(155), 223), Object.assign(fp(p.stableClaim().ms)));
  check(m.action === "restore", "a flickering 142/170 speaker verified at 155 is recognised (" + p.stableClaim().ms.toFixed(0) + " ms)");
  { // freshClaim: right after the microphone closed the reads are distrusted for 3 s, then the median of the new reads (not the held long-window value)
    p.noteDisturbance("microphone closed"); T = 64100; p.audibleCtxTime(); check(p.freshClaim(3000) === null, "freshClaim: nothing inside the 3 s after the mic closed");
    for (let ms = 64100; ms < 68000; ms += 100) { T = ms; p.audibleCtxTime(); }
    const f = p.freshClaim(3000); check(f && f.ms >= 140 && f.ms <= 172 && f.n >= 8, "freshClaim after the window: " + (f && f.ms.toFixed(0)) + " ms from " + (f && f.n) + " new reads");
  }
  p.setVerifiedMs(223, "test"); for (let ms = 68000; ms < 74000; ms += 100) { T = ms; p.audibleCtxTime(); }
  check(Math.abs(p.audibleLatency * 1000 - 223) < 0.01 && !!p.stableClaim(), "calibrated at 223: the claim is still smoothed (stable " + p.stableClaim().ms.toFixed(0) + " ms) for the later comparison");
}
console.log(fails ? "\nRESULT: FAIL (" + fails + ")" : "\nRESULT: PASS"); process.exit(fails ? 1 : 0);
