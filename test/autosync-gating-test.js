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

// ---- 0.6.2: assembling the microphone recording (audit claim: overlapping chunks threw / shifted the audio)
const AS = require("../www/auto-sync.js"), fsA = 48000, ramp = new Float32Array(16384); for (let i = 0; i < ramp.length; i++) ramp[i] = i + 1;
const chunk = (at, len) => ({ t: 1 + at / fsA, d: ramp.slice(at, at + len) });
const wrong = (r) => { let b = 0; for (let i = 0; i < r.samples.length; i++) if (r.samples[i] !== 0 && r.samples[i] !== i + 1) b++; return b; };
let r;
try { r = AS.assemble({ chunks: [chunk(0, 2048), chunk(1948, 2048)], fs: fsA }); ok(wrong(r) === 0 && r.samples.length === 3996 && r.overlaps === 1, "last chunk overlapping by 100 samples: trimmed, no throw (0.6.0 threw RangeError here)"); } catch (e) { ok(false, "overlap threw " + e.message); }
r = AS.assemble({ chunks: [chunk(0, 2048), chunk(1948, 2048), chunk(3996, 2048)], fs: fsA }); ok(wrong(r) === 0 && r.samples.length === 6044, "three chunks, two overlaps: every sample at its own time (0.6.0 shifted 1948 samples)");
r = AS.assemble({ chunks: [chunk(0, 2048), chunk(2048 + 4800, 2048)], fs: fsA }); ok(r.gaps === 1 && Math.abs(r.maxGapMs - 100) < 0.1 && r.samples[2048 + 100] === 0 && r.samples[2048 + 4800] === 2048 + 4800 + 1, "a 100 ms gap becomes silence and is reported");
r = AS.assemble({ chunks: [chunk(2048, 2048), chunk(0, 2048), chunk(2048, 2048)], fs: fsA }); ok(r.samples.length === 4096 && wrong(r) === 0, "out of order and duplicate chunks");

// ---- 0.6.2: ambiguous peaks (audit: a stronger reflection could win)
const tr = X.makeTrain(48000), N = Math.round(48000 * 12), rnd = (() => { let a = 7; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296 - 0.5; }; })();
const rec2 = (list) => { const x = new Float32Array(N); for (let i = 0; i < N; i++) x[i] = rnd() * 0.01; for (const [at, g] of list) for (let i = 0; i < tr.samples.length; i++) x[at + i] += tr.samples[i] * g; return x; };
const loc = (list) => X.locateTrain(rec2(list), 48000, tr, {});
let m = loc([[48000, 0.5]]); ok(m.ok && Math.abs(m.lagSamples - 48000) < 12, "single clean arrival found at the right place");
m = loc([[48000, 0.5], [48000 + 4800, 0.12]]); ok(m.ok && Math.abs(m.lagSamples - 48000) < 12, "weak echo 100 ms later: direct sound still chosen");
m = loc([[48000, 0.5], [48000 + 4800, 0.5]]); ok(!m.ok && m.ambiguous, "an equally strong copy 100 ms later: refused as ambiguous");
m = loc([[48000 - 4800, 0.35], [48000, 0.5]]); ok(!m.ok && m.ambiguous, "a weaker arrival 100 ms EARLIER than a stronger one (could be the direct sound): refused");
m = loc([[48000 - 4800, 0.5], [48000, 0.35]]); ok(m.ok && Math.abs(m.lagSamples - (48000 - 4800)) < 12, "the strong arrival is the earlier one: chosen");
m = loc([[48000, 0.5], [48000 + 480, 0.4]]); ok(m.ok && Math.abs(m.lagSamples - 48000) < 40, "a strong reflection only 10 ms later (inside the direct-sound window): still fine");
console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
