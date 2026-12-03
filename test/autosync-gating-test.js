#!/usr/bin/env node
// 0.6.1: the unknown-microphone-delay guard in decideOwn, and the plain maths of residual / applied.
"use strict";
const X = require("../www/calibrate.js");
let fails = 0; const ok = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
const good = { ok: true, trainZ: 500, nBursts: 8, spreadMs: 0.5 };
const dec = (raw, o) => X.decideOwn(Object.assign({ rawMs: raw }, good), o);

let d = dec(330, { lInMs: 25, lInSource: "assumed", btLikely: true });
ok(d.level === "low" && d.offsetMs == null && d.needMicCal, "330 ms raw, mic delay assumed (25): held back, needs the microphone step");
d = dec(330, { lInMs: 25, lInSource: "reported", btLikely: true });
ok(d.level === "low" && d.needMicCal, "same with a reported mic latency");
d = dec(330, { lInMs: 300, lInSource: "measured", btLikely: true });
ok(d.level !== "low" && d.offsetMs === 0 && d.noCorrection, "330 ms raw with a measured 300 ms microphone: ~0, nothing shifted");
d = dec(520, { lInMs: 300, lInSource: "measured", btLikely: true });
ok(d.level !== "low" && d.offsetMs === 220, "520 ms raw, mic 300 measured: +220 applied (a real Bluetooth/car delay)");
d = dec(120, { lInMs: 25, lInSource: "assumed", btLikely: true });
ok(d.level !== "low" && d.offsetMs === 95, "120 ms raw, mic assumed: below the guard, +95 applied (as in 0.6.0)");
d = dec(330, { lInMs: 25, lInSource: "measured", btLikely: false });
ok(d.level === "low" && d.implausible, "305 ms measured with no Bluetooth/car sign: refused (>250)");
d = dec(330, { lInMs: 25, lInSource: "measured", btLikely: true });
ok(d.level !== "low" && d.offsetMs === 305, "305 ms measured with Bluetooth likely: applied");
d = X.decideOwn(Object.assign({ rawMs: 100 }, good), { lInMs: 0 });
ok(d.level !== "low" && d.offsetMs === 100, "defaults (tests of 0.6.0) behave as before");
console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
