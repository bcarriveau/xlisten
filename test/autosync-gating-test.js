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
d = dec(323, { lInMs: 25, lInSource: "measured", btLikely: false, baselineOk: true, legacyRouteTrial: true });
ok(d.level === "ok" && d.legacyRouteTrial && d.offsetMs === 300, "Firefox field case: 298 ms residual with matching baseline is a trial candidate");
for (const opts of [{baselineOk:false},{lInSource:"assumed"},{legacyRouteTrial:false}]) { const q = dec(323, { lInMs:25,lInSource:"measured",btLikely:false,baselineOk:true,legacyRouteTrial:true,...opts }); ok(q.level==="low" && q.offsetMs==null,"trial guard rejects "+JSON.stringify(opts)); }
const weak = X.decideOwn({rawMs:323,ok:true,trainZ:8,nBursts:5,spreadMs:3}, {lInMs:25,lInSource:"measured",btLikely:false,baselineOk:true,legacyRouteTrial:true});
ok(weak.level==="low", "weak signal cannot bypass route gate");
d = dec(330, { lInMs: 25, lInSource: "measured", btLikely: true });
ok(d.level !== "low" && d.offsetMs === 305, "305 ms measured with Bluetooth likely: applied");
d = X.decideOwn(Object.assign({ rawMs: 100 }, good), { lInMs: 0 });
ok(d.level !== "low" && d.offsetMs === 100, "defaults (tests of 0.6.0) behave as before");

// ---- 0.6.2: assembling the microphone recording (audit claim: overlapping chunks threw / shifted the audio)
global.self = global; const AS = require("../www/auto-sync.js"), fsA = 48000, ramp = new Float32Array(16384); for (let i = 0; i < ramp.length; i++) ramp[i] = i + 1;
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

// ---- 0.6.2 real-phone data (Android 10 + Bluetooth speaker, claim ~190 ms): "tune by ear", no beeps on Bluetooth, spread-based confidence
d = dec(180, { lInMs: 360, lInSource: "measured", btLikely: true, claimMs: 191 });
ok(d.level === "low" && !d.tuneByEar && d.needBaseline && d.offsetMs == null, "0.6.8: claim 191 ms, -180 without a phone baseline: held back for the BASELINE, not for being early");
d = dec(245, { lInMs: 360, lInSource: "measured", btLikely: true, claimMs: 191 });
ok(d.level === "low" && !d.tuneByEar && d.needBaseline, "0.6.8: claim 191 ms, -115: same (early is not a reason to reject)");
d = dec(400, { lInMs: 360, lInSource: "measured", btLikely: true, claimMs: 191 });
ok(d.level === "low" && d.needBaseline && !d.tuneByEar && d.offsetMs == null, "claim 191 ms, no saved phone baseline: not applied on a Bluetooth output (needs the BT-off baseline)");
d = dec(625, { lInMs: 360, lInSource: "measured", btLikely: true, claimMs: 308, baselineOk: true });
ok(d.level === "ok" && d.btDifferential && d.estimated && d.offsetMs === 265, "BT with a saved phone baseline: differential +265 applied (Beta, level capped at ok)");
d = dec(250, { lInMs: 360, lInSource: "measured", btLikely: true, claimMs: 308, baselineOk: true });
ok(d.level === "ok" && d.btDifferential && d.offsetMs === -110 && !d.tuneByEar, "0.6.8: BT with baseline and an EARLY answer (-110 = over-compensated): a legitimate negative correction (" + d.offsetMs + ")");
d = dec(140, { lInMs: 25, lInSource: "measured", btLikely: false, claimMs: 80 });
ok(d.level !== "low" && !d.tuneByEar && !d.needBaseline, "claim 80 ms (phone speaker/wired): beeps still used");
d = dec(150, { lInMs: 25, lInSource: "assumed", btLikely: true, claimMs: 135 });
ok(d.level === "low" && d.needBaseline, "claim just over 130: not trusted");
{
  const a = new AS.AutoSync({}), mk = (m) => ({ level: "high", offsetMs: m, measuredMs: m, rawMs: m, score: 8, uncMs: 15, lInSource: "measured" });
  let c = a._combine([mk(-180), mk(-115)]);
  ok(c.level === "low" && c.offsetMs == null && /65/.test(c.reasons[0]), "two 'high' readings 65 ms apart (-180, -115): refused, spread 65 reported: " + c.reasons[0]);
  c = a._combine([mk(-180), mk(-115), mk(-176)]);
  ok(c.level !== "low" && Math.abs(c.offsetMs - -180) <= 5 && c.spreadMs === 4 && c.uncMs >= 5, "third reading agrees with the first: spread 4 reported");
  c = a._combine([mk(100), mk(118)]);
  ok(c.level === "ok" && c.spreadMs === 18 && c.uncMs >= 18, "18 ms apart: usable but 'ok', and +- is at least the spread (" + c.uncMs + ")");
  c = a._combine([mk(100), mk(106)]);
  ok(c.level === "high" && c.spreadMs === 6, "6 ms apart: high");
  c = a._combine([mk(100)]);
  ok(c.level === "low", "one reading alone is never enough");
}
try { global.localStorage = { _d: { "phonesync.micLat.v1": JSON.stringify({ ms: 360, label: "x", rate: 48000, t: 1 }) }, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = v; }, removeItem(k) { delete this._d[k]; } };
  ok(AS.AutoSync.loadMicCal("x", 48000) == null && global.localStorage.getItem("phonesync.micLat.v1") == null, "a mic delay saved by 0.6.1 (360 ms) is ignored and deleted");
  AS.AutoSync.saveMicCal(100, "x", 48000, { claimMs: 70 }); const l = AS.AutoSync.loadMicCal("x", 48000);
  ok(l && l.ms === 100, "a new baseline is saved under the v2 key"); } catch (e) { ok(false, "mic invalidation test: " + e); }

// ---- 0.6.5: wait for the next song instead of failing between songs
{ const W = AS.AutoSync.songWindow;
  ok(!W(-5.0, 239.4).ok && W(-5.0, 239.4).why === "starting", "position -5.0 s of 239.4 s (the gap before a song): wait, 'starting'");
  ok(!W(230, 239.4).ok && W(230, 239.4).why === "ending", "9 s left in the song: wait for the next one");
  ok(W(10, 239.4).ok && W(0.9, 120).ok, "a song with room left: go");
  ok(!W(null, 100).ok, "unknown position: wait"); }
console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
