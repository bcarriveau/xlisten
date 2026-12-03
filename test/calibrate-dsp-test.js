#!/usr/bin/env node
/*
 * Signal-processing test for the one-tap calibration (www/calibrate.js).  ALL SIMULATED: synthetic recordings of a
 * chirp train through a made-up room (direct path + reflections), noise, a mis-clocked microphone, dropouts,
 * clipping; plus two-source (radio + phone) recordings.  Nothing here is a measurement on a real phone.
 * Usage: node test/calibrate-dsp-test.js [--quick]
 */
"use strict";
const X = require("../www/calibrate.js");
const quick = process.argv.includes("--quick");
let fails = 0;
const check = (ok, msg) => { if (!ok) { fails++; console.log("  FAIL: " + msg); } };
const pct = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }
// add `x` delayed by `d` samples (fractional, Lanczos-8) times `amp`
function addTap(out, x, d, amp) {
  const di = Math.floor(d), fr = d - di, A = 8;
  const w = []; for (let k = -A + 1; k <= A; k++) { const t = k - fr; w.push(t === 0 ? 1 : (A * Math.sin(Math.PI * t) * Math.sin(Math.PI * t / A)) / (Math.PI * Math.PI * t * t)); }
  for (let i = 0; i < x.length; i++) {
    const xv = x[i] * amp; if (!xv) continue;
    for (let k = 0; k < w.length; k++) { const j = i + di + k - A + 1; if (j >= 0 && j < out.length) out[j] += xv * w[k]; }
  }
}
function room(x, fs, delayMs, r, o) {
  o = o || {};
  const out = new Float32Array(Math.round(x.length + (delayMs + 120) / 1000 * fs + fs * 1.5));
  addTap(out, x, delayMs / 1000 * fs, 1);
  const n = o.reflections == null ? 4 : o.reflections;
  for (let k = 0; k < n; k++) addTap(out, x, (delayMs + 1.5 + r() * 40) / 1000 * fs, (0.1 + 0.5 * r()) * (r() < 0.5 ? -1 : 1));
  if (o.strongReflection) addTap(out, x, (delayMs + 7) / 1000 * fs, o.strongReflection);   // louder than the direct sound
  return out;
}
function addNoise(rec, fs, sigRms, snrDb, r, mix) {
  const n = sigRms / Math.pow(10, snrDb / 20); let lp = 0; const a = Math.exp(-2 * Math.PI * 250 / fs);
  mix = mix == null ? 0.5 : mix;                       // share of "engine rumble" (low-pass noise) in the noise power
  for (let i = 0; i < rec.length; i++) {
    const w = gauss(r); lp = a * lp + (1 - a) * gauss(r) * 6;   // 6 ~ makes the one-pole noise comparable in power
    rec[i] += n * (Math.sqrt(1 - mix) * w + Math.sqrt(mix) * lp);
  }
}
function burstRms(train, gain) { let s = 0, c = 0; train.starts.forEach((st) => { for (let i = 0; i < train.chirpLen; i++) { const v = train.samples[st + i] * gain; s += v * v; c++; } }); return Math.sqrt(s / c); }

const fsList = quick ? [48000] : [48000, 44100];
const trials = quick ? 12 : 40;

// ---- 1. accuracy against noise and room ---------------------------------------------------------------------------------
console.log("SIMULATED chirp train (8 bursts, 6.9 s) through a made-up room: direct + 4 random reflections (up to 45 ms, up to -4 dB), noise = half white, half engine rumble");
console.log("SNR = rms of a beep at the microphone vs rms of the noise.  error = estimated minus true arrival time of the train (ms)");
console.log("SNR dB  trials  |err| p50   p95    max   | level high/ok/low | accepted but wrong (>5 ms)");
for (const snr of [30, 15, 5, 0, -5, -10]) {
  const errs = [], lv = { high: 0, ok: 0, low: 0 }; let wrong = 0, N = 0;
  for (const fs of fsList) {
    const train = X.makeTrain(fs);
    for (let t = 0; t < trials; t++) {
      const r = rng(1000 + t * 7 + snr * 13 + fs);
      const trueMs = 40 + r() * 600;
      const rec = room(train.samples, fs, trueMs, r); const g = 0.1 + 0.5 * r(); for (let i = 0; i < rec.length; i++) rec[i] *= g;
      addNoise(rec, fs, burstRms(train, g), snr, r);
      const m = X.locateTrain(rec, fs, train, { searchLo: 0, searchHi: Math.round(1.5 * fs) });
      const est = m.lagSamples / fs * 1000, err = est - trueMs;
      const d = X.decideOwn(Object.assign({ rawMs: est }, m), { lInMs: 0 });
      lv[d.level]++; N++;
      if (d.level !== "low") { errs.push(Math.abs(err)); if (Math.abs(err) > 5) wrong++; }
    }
  }
  console.log(`${String(snr).padStart(6)}  ${String(N).padStart(6)}  ${pct(errs, .5).toFixed(2).padStart(9)} ${pct(errs, .95).toFixed(2).padStart(6)} ${Math.max(...errs, 0).toFixed(2).padStart(7)}   | ${lv.high}/${lv.ok}/${lv.low}`.padEnd(70) + ` | ${wrong}`);
  if (snr >= 5) { check(wrong === 0, `SNR ${snr}: no accepted result may be wrong`); check(lv.low <= N * 0.1, `SNR ${snr}: should accept nearly all (${lv.low} low of ${N})`); check(pct(errs, .95) < 1.5, `SNR ${snr}: p95 error under 1.5 ms`); }
  if (snr <= 0) check(wrong === 0, `SNR ${snr}: a wrong answer must be rejected as low confidence, never accepted`);
}

// ---- 2. awkward cases ------------------------------------------------------------------------------------------------------
console.log("\nAwkward cases (SNR 15 dB unless noted), 48 kHz, " + trials + " trials each:");
const fs0 = 48000, train0 = X.makeTrain(fs0);
function runCase(name, make, accept) {
  const errs = [], lv = { high: 0, ok: 0, low: 0 }; let wrong = 0;
  for (let t = 0; t < trials; t++) {
    const r = rng(5000 + t * 31); const trueMs = 60 + r() * 500;
    const rec = make(trueMs, r);
    const m = X.locateTrain(rec, fs0, train0, { searchLo: 0, searchHi: Math.round(1.5 * fs0) });
    const est = m.lagSamples / fs0 * 1000, err = est - trueMs, d = X.decideOwn(Object.assign({ rawMs: est }, m), { lInMs: 0 });
    lv[d.level]++; if (d.level !== "low") { errs.push(Math.abs(err)); if (Math.abs(err) > 5) wrong++; }
  }
  console.log(`  ${name.padEnd(52)} |err| p50 ${pct(errs, .5).toFixed(2).padStart(5)} p95 ${pct(errs, .95).toFixed(2).padStart(5)} ms  high/ok/low ${lv.high}/${lv.ok}/${lv.low}  accepted-wrong ${wrong}`);
  check(wrong === 0, name + ": no accepted wrong result");
  if (accept) accept(errs, lv);
}
const base = (trueMs, r, o, snr, g0) => { const rec = room(train0.samples, fs0, trueMs, r, o); const g = g0 || 0.3; for (let i = 0; i < rec.length; i++) rec[i] *= g; addNoise(rec, fs0, burstRms(train0, g), snr == null ? 15 : snr, r); return rec; };
runCase("reflection 3 dB LOUDER than the direct sound", (ms, r) => base(ms, r, { strongReflection: 1.4 }), (e) => check(pct(e, .95) < 2.5, "leading edge should pick the direct sound (p95 " + pct(e, .95).toFixed(2) + ")"));
runCase("microphone clock 300 ppm fast", (ms, r) => { const rec = base(ms, r); const k = 1 + 300e-6; const o = new Float32Array(rec.length); for (let i = 0; i < o.length; i++) { const p = i * k, j = Math.floor(p), f = p - j; o[i] = j + 1 < rec.length ? rec[j] * (1 - f) + rec[j + 1] * f : 0; } return o; });
runCase("40 ms dropout in the middle of the recording", (ms, r) => { const rec = base(ms, r); const s = Math.round((ms / 1000 + 3.0) * fs0); for (let i = s; i < s + 0.04 * fs0; i++) rec[i] = 0; return rec; });
runCase("clipped microphone (gain x8, hard clip at 1)", (ms, r) => { const rec = base(ms, r, null, 15, 0.3); for (let i = 0; i < rec.length; i++) rec[i] = Math.max(-1, Math.min(1, rec[i] * 8)); return rec; });
runCase("music playing at the same loudness as the beeps", (ms, r) => { const rec = base(ms, r, null, 25); let ph = 0, f = 220; for (let i = 0; i < rec.length; i++) { if (i % 12000 === 0) f = 110 * Math.pow(2, Math.floor(r() * 24) / 12); ph += 2 * Math.PI * f / fs0; rec[i] += 0.12 * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph) + 0.3 * (r() - 0.5)); } return rec; });
runCase("very little room: no reflections, SNR 25", (ms, r) => base(ms, r, { reflections: 0 }, 25));
runCase("heavy echo: 12 reflections", (ms, r) => base(ms, r, { reflections: 12 }));

// ---- 3. nothing there ---------------------------------------------------------------------------------------------------
{
  let acc = 0, N = quick ? 40 : 200;
  for (let t = 0; t < N; t++) {
    const r = rng(9000 + t); const rec = new Float32Array(Math.round(9 * fs0)); addNoise(rec, fs0, 0.05, 0, r, t % 2 ? 0.8 : 0.2);
    if (t % 5 === 0) for (let i = 0; i < rec.length; i += 2400) for (let j = 0; j < 300 && i + j < rec.length; j++) rec[i + j] += 0.2 * Math.sin(j * 0.4);   // clicks
    const m = X.locateTrain(rec, fs0, train0, { searchLo: 0, searchHi: Math.round(1.5 * fs0) });
    const d = X.decideOwn(Object.assign({ rawMs: m.lagSamples / fs0 * 1000 }, m), { lInMs: 0 });
    if (d.level !== "low") acc++;
  }
  console.log(`\nNo beeps at all (noise and clicks only): ${N} trials, falsely accepted ${acc}`);
  check(acc === 0, "noise-only recordings must always be rejected");
}

// ---- 4. the microphone-latency guess limits absolute accuracy ---------------------------------------------------------------------------
{
  const errs = []; const r = rng(77);
  for (let t = 0; t < 500; t++) {
    const trueD = 200 + r() * 60, lInTrue = 10 + r() * 35;                  // the phone delay we want, and the (unknown) mic latency
    const m = { ok: true, trainZ: 500, nBursts: 8, spreadMs: 0.3, rawMs: trueD + lInTrue };
    const d = X.decideOwn(m, { lInMs: 25 });
    errs.push(Math.abs(d.offsetMs - trueD));
  }
  console.log(`\nWith the microphone latency GUESSED as 25 ms while it is really 10-45 ms (assumption, not measured): offset error p50 ${pct(errs, .5).toFixed(0)} ms, p95 ${pct(errs, .95).toFixed(0)} ms, max ${Math.max(...errs).toFixed(0)} ms`);
  console.log("  -> own-chirp mode is good to about +-20 ms on a real phone unless the microphone latency is known; the radio/speaker mode has no such term.");
  check(pct(errs, .95) < 22, "latency-guess error stays within +-22 ms for a 10-45 ms real mic latency");
  const dz = X.decideOwn({ ok: true, trainZ: 500, nBursts: 8, spreadMs: 0.3, rawMs: 25 + 12 }, { lInMs: 25 });
  check(dz.offsetMs === 0 && dz.noCorrection, "a phone already in sync (+12 ms) is left at 0 instead of being nudged by the guess");
  const bad = X.decideOwn({ ok: true, trainZ: 500, nBursts: 8, spreadMs: 0.3, rawMs: 2500 }, {});
  check(bad.level === "low" && bad.offsetMs == null, "an implausible 2.5 s delay is rejected");
}

// ---- 5. two sources: radio/speakers + phone (phone muted for the second window) --------------------------------------------------------------------
console.log("\nTwo sources (reference = FM radio / show speakers at ~0 delay; the phone plays the same sound delta ms later and is muted for the 2nd window):");
function music(fs, sec, r) {   // 'music': notes with harmonics and decay + noise hits, not periodic
  const out = new Float32Array(Math.round(sec * fs)); let i = 0;
  while (i < out.length) { const f = 110 * Math.pow(2, Math.floor(r() * 30) / 12), len = Math.round((0.1 + 0.4 * r()) * fs), a = 0.3 + 0.4 * r();
    for (let j = 0; j < len && i + j < out.length; j++) { const t = j / fs, e = Math.exp(-4 * t); out[i + j] += a * e * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t) + 0.3 * Math.sin(6 * Math.PI * f * t)); }
    if (r() < 0.3) for (let j = 0; j < 0.05 * fs && i + j < out.length; j++) out[i + j] += (r() - 0.5) * 0.6 * Math.exp(-j / (0.01 * fs));
    i += Math.round((0.12 + 0.3 * r()) * fs); }
  return out;
}
const markerCache = {};
function marker(fs, sec) { const k = fs + "/" + sec; return markerCache[k] || (markerCache[k] = X.makeMarker(fs, sec).samples); }   // the real marker file generator
function dualCase(label, mkRef, o) {
  o = o || {};
  const errs = [], lv = { high: 0, ok: 0, low: 0 }; let wrong = 0;
  for (let t = 0; t < trials; t++) {
    const r = rng(300 + t * 17), fs = 48000;
    const ref = mkRef(fs, r), delta = o.delta != null ? o.delta : 40 + r() * 400, refDelay = 20 + r() * 60, phoneGain = (o.gainLo || 0.5) + (1 - (o.gainLo || 0.5)) * r();
    const rooms = [room(ref, fs, refDelay, r, { reflections: 4 }), room(ref, fs, refDelay + delta, r, { reflections: 4 })];
    // recording of length 11.5 s: window A = [0, 5] phone audible, window B = [6.4, 11.4] phone muted; show time == recording time here
    const total = Math.round(11.5 * fs), rec = new Float32Array(total);
    for (let i = 0; i < total; i++) { const ph = (i / fs < 5.6) ? (rooms[1][i] || 0) * phoneGain : 0; rec[i] = (rooms[0][i] || 0) * 0.5 + ph * 0.5; }
    addNoise(rec, fs, o.noise || 0.1, o.snr == null ? 15 : o.snr, r);
    const A = rec.subarray(0, Math.round(5 * fs)), B = rec.subarray(Math.round(6.4 * fs), Math.round(11.4 * fs));
    const refA = ref.subarray(Math.round(0.5 * fs), Math.round(3.5 * fs)), refB = ref.subarray(Math.round(6.9 * fs), Math.round(9.9 * fs));
    const m = X.locateDualAB(A, B, refA, refB, fs, { searchLo: 0, searchHi: Math.round(1.6 * fs) });
    const d = X.decideDual(m, 0);
    lv[d.level]++;
    if (d.level !== "low") { const e = m.deltaMs - delta; errs.push(Math.abs(e)); if (Math.abs(e) > 4) { wrong++; if (process.env.DSP_DEBUG) console.log("    wrong: trial", t, "true delta", delta.toFixed(1), "got", m.deltaMs.toFixed(1), JSON.stringify({ ratio: m.ratio, aligned: m.aligned, refZ: m.refZ, phoneZ: m.phoneZ, gamma: m.gamma, halves: m.halves, level: d.level, gain: phoneGain })); } }
  }
  console.log(`  ${label.padEnd(44)} |delta err| p50 ${pct(errs, .5).toFixed(2)} p95 ${pct(errs, .95).toFixed(2)} ms   high/ok/low ${lv.high}/${lv.ok}/${lv.low}  accepted-wrong ${wrong}`);
  check(wrong === 0, label + ": no accepted wrong two-source result");
  return lv;
}
{
  const l1 = dualCase("show music (about 12 s of it)", (fs, r) => music(fs, 12, r)); check(l1.low <= trials * 0.25, "music: most recordings accepted (" + l1.low + " low)");
  const l2 = dualCase("marker chirp train (12 s)", (fs) => marker(fs, 12)); check(l2.low <= trials * 0.1, "marker: nearly all accepted (" + l2.low + " low)");
  dualCase("music, phone 3-20 dB quieter than the radio", (fs, r) => music(fs, 12, r), { gainLo: 0.1 });
  dualCase("marker, SNR 5 dB", (fs) => marker(fs, 12), { snr: 5 });
  dualCase("marker, phone only 15 ms behind", (fs) => marker(fs, 12), { delta: 15 });
  dualCase("marker, car-sized delay 230 ms", (fs) => marker(fs, 12), { delta: 230 });
  // phone ahead of the radio
  {
    const r = rng(11), fs = 48000, ref = marker(fs, 12), total = Math.round(11.5 * fs), rec = new Float32Array(total);
    const t1 = room(ref, fs, 100, r, { reflections: 3 }), t2 = room(ref, fs, 100 - 60, r, { reflections: 3 });
    for (let i = 0; i < total; i++) rec[i] = (t1[i] || 0) * 0.5 + (i / fs < 5.6 ? (t2[i] || 0) * 0.4 : 0);
    addNoise(rec, fs, 0.1, 15, r);
    const m = X.locateDualAB(rec.subarray(0, 5 * fs), rec.subarray(6.4 * fs, 11.4 * fs), ref.subarray(0.5 * fs, 3.5 * fs), ref.subarray(6.9 * fs, 9.9 * fs), fs, { searchLo: 0, searchHi: 1.6 * fs });
    console.log(`  phone 60 ms AHEAD of the radio: measured ${m.deltaMs && m.deltaMs.toFixed(1)} ms`);
    check(m.two && Math.abs(m.deltaMs + 60) < 3, "negative delta measured");
  }
  // only the radio audible (phone muted all along): must not invent a delay
  {
    const r = rng(4242), fs = 48000, ref = marker(fs, 12), total = Math.round(11.5 * fs), rec = new Float32Array(total);
    const t1 = room(ref, fs, 50, r, { reflections: 3 }); for (let i = 0; i < total; i++) rec[i] = (t1[i] || 0) * 0.5;
    addNoise(rec, fs, 0.1, 15, r);
    const m = X.locateDualAB(rec.subarray(0, 5 * fs), rec.subarray(6.4 * fs, 11.4 * fs), ref.subarray(0.5 * fs, 3.5 * fs), ref.subarray(6.9 * fs, 9.9 * fs), fs, { searchLo: 0, searchHi: 1.6 * fs });
    const d = X.decideDual(m, 0);
    console.log("  phone silent all along: level " + d.level + " (" + (d.reasons[0] || "") + ")");
    check(d.level === "low", "phone not audible -> low confidence, no offset");
  }
  // nothing but noise
  {
    let acc = 0; for (let t = 0; t < 30; t++) { const r = rng(900 + t), fs = 48000, ref = marker(fs, 12), total = Math.round(11.5 * fs), rec = new Float32Array(total); addNoise(rec, fs, 0.05, 0, r);
      const m = X.locateDualAB(rec.subarray(0, 5 * fs), rec.subarray(6.4 * fs, 11.4 * fs), ref.subarray(0.5 * fs, 3.5 * fs), ref.subarray(6.9 * fs, 9.9 * fs), fs, { searchLo: 0, searchHi: 1.6 * fs }); if (X.decideDual(m, 0).level !== "low") acc++; }
    console.log("  noise only: falsely accepted " + acc + " of 30"); check(acc === 0, "noise only never accepted (two-source)");
  }
}

// ---- 6. microphone choice ---------------------------------------------------------------------------------------------------------------
{
  const dev = (label, id) => ({ kind: "audioinput", label, deviceId: id });
  const a = X.pickMic([dev("Default - Bluetooth Headset", "d"), dev("Bluetooth Headset", "b"), dev("Microphone array (built-in)", "m")]);
  const b = X.pickMic([dev("Bluetooth Headset", "b")]);
  const c = X.pickMic([dev("", "x")]);
  check(a.deviceId === "m", "built-in mic preferred over Bluetooth"); check(b.btOnly && b.deviceId === null, "only a Bluetooth mic: flagged"); check(c.deviceId === null, "no labels: use the default");
  console.log("\nmic choice: built-in preferred over Bluetooth (" + a.label + "), BT-only flagged (" + b.btOnly + "), unlabeled -> default");
}
console.log("\nRESULT: " + (fails ? "FAIL (" + fails + ")" : "PASS"));
process.exit(fails ? 1 : 0);
