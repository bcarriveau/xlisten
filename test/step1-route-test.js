// 0.6.13: Step 1 must use a FRESH output reading, not the 20 s claim median.
// Bill's 0.6.12: Bluetooth was on, he turned it off, tapped Step 1, and was told "looks like Bluetooth" because preMicClaim was still the BT median.
"use strict";
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { AutoSync } = require("../www/auto-sync.js");
const { FakeCtx, FakeEl } = require("./fake-webaudio.js");
let fails = 0; const check = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };

const mk = (claimAt) => {
  let T = 0;
  const ctx = new FakeCtx({ T: () => T, rnd: Math.random, latencySec: 0.3 });
  const p = new WebAudioPlayer({ ctx, el: new FakeEl(), fetch: () => {}, now: () => T });
  const ots = ctx.getOutputTimestamp.bind(ctx);
  ctx.getOutputTimestamp = () => { const r = ots(), c = claimAt(T); r.contextTime += (300 - c) / 1000; return r; };
  const drive = (from, to) => { for (let ms = from; ms < to; ms += 100) { T = ms; p.audibleCtxTime(); } };
  return { p, get T() { return T; }, set T(v) { T = v; }, drive, claimAt };
};

console.log("A. player: after a device change the 20 s ring does not mix the two outputs");
{
  let claim = 300; const e = mk((t) => claim);
  e.drive(0, 15000);                                                // 15 s of Bluetooth at 300 ms
  const preBt = e.p.preMicClaim();
  check(preBt && Math.abs(preBt.ms - 300) < 15, "after 15 s on Bluetooth, preMicClaim is ~300 ms (" + (preBt && preBt.ms) + ")");
  e.p.noteRouteChange("audio device changed");                      // Bill turns Bluetooth off
  claim = 53;
  e.drive(e.T, e.T + 2000);                                         // 2 s on the phone speaker
  const pre = e.p.preMicClaim();
  check(pre === null || (pre.ms < 130 && pre.n >= 8), "2 s after the change, preMicClaim is not the Bluetooth median (got " + (pre ? pre.ms + " ms from " + pre.n + " reads" : "null, fewer than 8 fresh reads") + ")");
  check(e.p.lastRouteChangeAt > 0, "lastRouteChangeAt is exposed (" + e.p.lastRouteChangeAt + ")");
  check(e.p.drainLatEvents().some((l) => /claim history started afresh/.test(l)), "logged: claim history started afresh");
}

console.log("B. Step 1 decision: fresh current reading, never the stale 20 s median");
{
  // Bill's case: 15 s of BT 300, then speaker 53, tap Step 1 after 2 s
  const stalePre = { ms: 300, n: 100, rangeMs: 4, stable: true, src: "playback" };   // what 0.6.12 would have used
  const probe = { med: 53, min: 51, max: 55, n: 10 };                                 // the current route probe
  const d = AutoSync.freshSpeakerClaim({ routeBefore: probe, lastRouteAt: 15000, now: 17000, preClaim: stalePre });
  check(d.ms === 53 && /current output/.test(d.src), "Bill: current reading 53 ms is used, not the 300 ms median (got " + d.ms + " from " + d.src + ")");
  check(d.settling, "2 s after the change the output is still treated as settling (Step 1 waits and re-checks)");
  const d2 = AutoSync.freshSpeakerClaim({ routeBefore: { med: 53, min: 52, max: 54, n: 10 }, lastRouteAt: 15000, now: 20000 });
  check(!d2.settling && d2.ms === 53, "after 5 s the same 53 ms reading is settled, Step 1 proceeds");
  const still = AutoSync.freshSpeakerClaim({ routeBefore: { med: 305, min: 300, max: 310, n: 10 }, lastRouteAt: 0, now: 30000 });
  check(still.ms >= 130 && !still.settling, "still on Bluetooth (305 ms): the fresh reading is >= 130 ms, Step 1 must refuse");
}

console.log("C. _finishCapBase / the refusal use the fresh reading and put it in the message");
{
  const as = Object.create(AutoSync.prototype);
  const logs = []; as.d = { simRoom: null, log: (x) => logs.push(x) }; as._log = (x) => logs.push(x);
  as._freshSpeakerClaim = (before) => AutoSync.freshSpeakerClaim({ routeBefore: before, lastRouteAt: 0, now: 20000 });
  const refuse = (probeMed, preMs) => {
    const R = { reasons: [], preClaim: preMs != null ? { ms: preMs, src: "playback", n: 80, stable: true } : null, route: { before: { med: probeMed, min: probeMed - 2, max: probeMed + 2, n: 10 } }, freshClaim: AutoSync.freshSpeakerClaim({ routeBefore: { med: probeMed, min: probeMed - 2, max: probeMed + 2, n: 10 }, lastRouteAt: 0, now: 20000 }) };
    as._finishCapBase(R, [], { label: "", settings: {} });
    return R;
  };
  const ok = refuse(53, 300);
  check(!ok.btOutput && !ok.reasons.some((r) => /looks like Bluetooth/.test(r)), "probe 53, stale preClaim 300: Step 1 is NOT refused (" + (ok.reasons[0] || "no BT reason") + ")");
  const no = refuse(305, 300);
  check(no.btOutput && /305 ms right now/.test(no.reasons[0]) && /current output reading/.test(no.reasons[0]), "still on Bluetooth 305 ms: refused, message has the fresh value: " + no.reasons[0].slice(0, 140));
  check(logs.some((l) => /Step 1 refused: current output reading 305/.test(l)), "timing log has the fresh 305 ms reading");
}

console.log("D. _finishMic also uses the fresh reading, not the applied/held outLatMs");
{
  const as = Object.create(AutoSync.prototype);
  as.d = { simRoom: null, log: () => {} }; as._log = () => {};
  as._freshSpeakerClaim = () => ({ ms: 53, src: "current output reading (just before the test)" });
  const R = { reasons: [], route: {}, freshClaim: { ms: 53, src: "current output reading (just before the test)" } };
  const results = [
    { level: "low", rawMs: null, outLatMs: 300, error: "x" },   // stale held claim of 300 would have refused in 0.6.12
  ];
  // _finishMic returns early on results[0].error first... set no error, not enough good readings
  results[0].error = null;
  as._finishMic(R, results, { label: "", settings: {}, processing: false });
  check(!R.btOutput, "_finishMic with outLatMs 300 but fresh reading 53: does not refuse as Bluetooth");
  const R2 = { reasons: [], route: {}, freshClaim: { ms: 280, src: "current output reading (just before the test)" } };
  as._finishMic(R2, [{ level: "low", rawMs: null, outLatMs: 40 }], { label: "", settings: {}, processing: false });
  check(R2.btOutput && /280 ms right now/.test(R2.reasons[0]), "_finishMic still refuses when the fresh reading is 280 ms: " + (R2.reasons[0] || "").slice(0, 100));
}

console.log(fails ? "\nRESULT: FAIL (" + fails + ")" : "\nRESULT: PASS");
process.exit(fails ? 1 : 0);
