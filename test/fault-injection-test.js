#!/usr/bin/env node
// 0.6.8 fault injection for the beep detector (www/calibrate.js), ALL SIMULATED: a delay that changes in the middle of the recording
// (a 165 ms Bluetooth step) has no single answer, so locateTrain must refuse instead of returning a mixture (0.6.7 returned ~433 ms
// for 300 -> 465 ms).  Clean signals and small changes must still be measured.  Plus: negative residuals are legitimate.
"use strict";
const X = require("../www/calibrate.js");
let fails = 0; const ok = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
const fs = 48000, tr = X.makeTrain(fs);
function rec(baseSec, step, at, seed, jitterMs) {
  let a = seed || 1; const r = () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; };
  const out = new Float32Array(tr.length + fs * 2);
  tr.starts.forEach((s, k) => { const d = Math.round((baseSec + (k >= at ? step : 0) + (jitterMs ? (r() - 0.5) * 2 * jitterMs / 1000 : 0)) * fs); for (let i = 0; i < tr.chirpLen; i++) out[s + d + i] += tr.chirp[i] * 0.3; });
  for (let i = 0; i < out.length; i++) out[i] += (r() - 0.5) * 0.02;
  return out;
}
const ms = (m) => (m.ok ? (m.lagSamples / fs * 1000).toFixed(1) : "refused: " + m.reasons[0]);
let m = X.locateTrain(rec(0.3, 0, 99), fs, tr); ok(m.ok && Math.abs(m.lagSamples / fs * 1000 - 300) < 2, "clean 300 ms: " + ms(m));
m = X.locateTrain(rec(0.3, 0, 99, 3, 6), fs, tr); ok(m.ok && Math.abs(m.lagSamples / fs * 1000 - 300) < 6, "beeps jittered +-6 ms: " + ms(m));
m = X.locateTrain(rec(0.3, 0.015, 4), fs, tr); ok(m.ok && Math.abs(m.lagSamples / fs * 1000 - 307) < 10, "15 ms change halfway (within tolerance): measured " + ms(m));
for (const [st, at] of [[0.165, 4], [0.165, 2], [0.165, 6], [-0.165, 4], [0.08, 4], [0.25, 3]]) {
  m = X.locateTrain(rec(0.3, st, at), fs, tr);
  ok(!m.ok && m.delayStep, `delay step ${Math.round(st * 1000)} ms after beep ${at}: refused (${m.ok ? "returned " + ms(m) : m.reasons[0]})`);
}
// a delay step seen by the whole pipeline: decideOwn gets no measurement
const d = X.decideOwn(X.locateTrain(rec(0.3, 0.165, 4), fs, tr), { lInMs: 25, lInSource: "measured", btLikely: true, claimMs: 300, baselineOk: true });
ok(d.level === "low" && d.offsetMs == null && /changed/.test(d.reasons[0] || ""), "decideOwn: nothing suggested for a recording with two delays (" + (d.reasons[0] || "").slice(0, 60) + ")");
// negative residual = over-compensation, legitimate
const good = { ok: true, trainZ: 500, nBursts: 8, spreadMs: 0.5 };
const n = X.decideOwn(Object.assign({ rawMs: 360 - 165 }, good), { lInMs: 360, lInSource: "measured", btLikely: true, claimMs: 300, baselineOk: true });
ok(n.level !== "low" && n.offsetMs === -165, "player applies 300 ms for a 135 ms speaker: -165 ms suggested, not rejected (" + n.offsetMs + ")");
console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
