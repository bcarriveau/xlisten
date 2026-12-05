// 0.6.14: Direct Auto-sync uses the capture-timestamp loop as the measured total (no Step 1 required).
"use strict";
const X = require("../www/calibrate.js");
const { AutoSync } = require("../www/auto-sync.js");
let fails = 0; const check = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };

const pair = (a, b, gA, gB) => [
  { signal: "sweep400", loopMs: a, nBursts: 8, graphLoopMs: gA },
  { signal: "noise500", loopMs: b, nBursts: 8, graphLoopMs: gB },
];

console.log("A. Bill's JBL: direct loop ~332 ms, Chrome ~300, two-step would have been ~324");
{
  const d = X.decideDirect({ readings: pair(332, 333, 340, 341), preClaim: { ms: 300, stable: true, src: "playback" }, needTwoSignals: true });
  check(d.ok && d.method === "direct" && Math.abs(d.totalMs - 332.5) < 0.1 && d.action === "apply", "JBL without a baseline: total is the loop " + d.totalMs + " ms, apply (vs Chrome 300, " + Math.round(d.claimDiffMs) + " ms apart)");
  check(d.measuredClass === "bt" && d.applyTotalMs === 333, "class bt, apply 333 ms");
  const d2 = X.decideDirect({ readings: pair(332, 333), base: { loopMs: 38, claimMs: 30 }, preClaim: { ms: 300, stable: true, src: "playback" }, needTwoSignals: true });
  check(d2.ok && Math.abs(d2.totalMs - 332.5) < 0.1 && Math.abs(d2.twoStepMs - 324.5) < 0.1 && Math.abs(d2.directVsTwoStepMs - 8) < 0.1, "with a fine-tune baseline: still uses direct " + d2.totalMs + ", two-step would be " + d2.twoStepMs + " (difference " + d2.directVsTwoStepMs + ")");
  check(d2.reasons.some((r) => /direct 333 ms vs two-step 325 ms/.test(r) || /direct 332 ms vs two-step 324 ms/.test(r) || /used the direct number/.test(r)), "reason logs both answers: " + d2.reasons.filter((r) => /two-step/.test(r))[0]);
}

console.log("B. Chrome already right, two-signal agreement, refusals");
{
  const ok = X.decideDirect({ readings: pair(38, 39), preClaim: { ms: 30, stable: true, src: "playback" }, needTwoSignals: true });
  check(ok.ok && ok.action === "confirmed" && ok.measuredClass === "local" && Math.abs(ok.claimDiffMs - 8.5) < 0.1, "phone speaker loop 38.5 vs claim 30: confirmed (within 25 ms), class local");
  const no = X.decideDirect({ readings: pair(332, 350), preClaim: { ms: 300, stable: true, src: "playback" }, needTwoSignals: true });
  check(!no.ok && /disagree/.test(no.reasons[0]), "signals 18 ms apart: refused (" + no.reasons[0] + ")");
  const one = X.decideDirect({ readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8 }], needTwoSignals: true });
  check(!one.ok && /only one clean/.test(one.reasons[0]), "one signal: refused");
  const same = X.decideDirect({ readings: [{ signal: "sweep400", loopMs: 332, nBursts: 8 }, { signal: "sweep400", loopMs: 333, nBursts: 8 }], needTwoSignals: true });
  check(!same.ok && /DIFFERENT test signals/.test(same.reasons[0]), "two of the same signal: refused");
  const AA = X.decideDirect({ readings: pair(223, 224), preClaim: { ms: 150, stable: true, src: "playback" }, needTwoSignals: true });
  check(AA.ok && AA.action === "apply" && Math.round(AA.claimDiffMs) === 74 && AA.applyTotalMs === 224, "Android Auto-like: loop 223.5 vs Chrome 150, apply (74 ms short)");
}

console.log("C. post-mic check still refuses a route change, and compares a missing pre-claim after the mic");
{
  const readings = pair(332, 333);
  const run = (pre, post) => {
    const dec = X.decideDirect({ readings, preClaim: pre == null ? null : { ms: pre, stable: true, src: "playback" }, needTwoSignals: true });
    const R = { ok: dec.ok, capDecision: dec, reasons: [], action: dec.action, postClaim: post == null ? null : { ms: post, n: 30 } };
    const a = Object.create(AutoSync.prototype); a.d = { log: () => {} }; a._log = () => {}; a._checkPostClaim(R); return { R, dec };
  };
  let r = run(300, 305); check(r.R.ok && r.dec.action === "apply" && r.dec.postClaimMs === 305, "pre 300, post 305 (5 ms): applied, post-mic recorded");
  r = run(300, 40); check(!r.R.ok && r.R.outputChanged && /phone speaker output/.test(r.R.reasons[0]), "post-mic 40 after a Bluetooth measurement: NOT applied");
  r = run(300, 360); check(!r.R.ok && r.R.outputChanged, "pre 300, post 360 (> 40 ms): NOT applied");
  r = run(53, 305); check(r.R.ok && r.dec.action === "apply" && r.dec.compareClaimMs === 305 && Math.round(r.dec.claimDiffMs) === 28 && !r.dec.noCompare, "pre 53 (speaker) then post 305: compared after the mic, apply (" + Math.round(r.dec.claimDiffMs) + " ms apart)");
  r = run(53, 320); check(r.R.ok && r.dec.action === "confirmed", "pre 53, post 320 vs loop 332.5: within 25, confirmed after the mic");
}

console.log(fails ? "\nRESULT: FAIL (" + fails + ")" : "\nRESULT: PASS");
process.exit(fails ? 1 : 0);
