#!/usr/bin/env node
/*
 * 0.6.10: the three selectable test signals (sweep120 = the current one, sweep400, noise500 = coded noise) through synthetic acoustic paths.
 * For each signal: found at the right delay in a clean capture and in noisy / echoey ones, found when the LISTENING phone runs at another
 * sample rate than the PLAYING phone (the multisine is defined in continuous time), NOT found in pure noise, and NOT mistaken for each
 * other.  Also the mic-test statistics (stage 1) and the spectrogram helper.
 */
"use strict";
const X = require("../www/calibrate.js");
let fails = 0; const check = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
let seed = 777; const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

// Catmull-Rom resampling of a continuous-time-ish signal from fsA to fsB (band stays below 4.5 kHz, far from Nyquist)
function resample(x, fsA, fsB) {
  const n = Math.floor(x.length * fsB / fsA), o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i * fsA / fsB, k = Math.floor(t), f = t - k, p0 = x[k - 1] || 0, p1 = x[k] || 0, p2 = x[k + 1] || 0, p3 = x[k + 2] || 0;
    o[i] = p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  }
  return o;
}
// room: delay, gain, echoes, white noise sigma, low-frequency "engine" hum, and a band-limited "speech-like" interferer
function capture(sig, fsPlay, fsRec, o) {
  o = Object.assign({ delayMs: 187, gain: 0.5, noise: 0.02, echoes: [], hum: 0, babble: 0, lead: 1.0, tail: 1.5 }, o || {});
  let x = sig;
  if (fsPlay !== fsRec) x = resample(x, fsPlay, fsRec);
  const n = Math.round((x.length / fsRec + o.lead + o.tail) * fsRec) + Math.round(o.delayMs / 1000 * fsRec), y = new Float32Array(n);
  const d0 = Math.round((o.lead + o.delayMs / 1000) * fsRec);
  for (let i = 0; i < x.length; i++) y[d0 + i] += o.gain * x[i];
  for (const e of o.echoes) { const de = Math.round(e.ms / 1000 * fsRec); for (let i = 0; i < x.length && d0 + de + i < n; i++) y[d0 + de + i] += o.gain * e.g * x[i]; }
  let b = 0;
  for (let i = 0; i < n; i++) {
    y[i] += o.noise * gauss();
    if (o.hum) y[i] += o.hum * Math.sin(2 * Math.PI * 120 * i / fsRec);
    if (o.babble) { b = 0.97 * b + 0.25 * gauss(); y[i] += o.babble * b * (0.5 + 0.5 * Math.sin(2 * Math.PI * 3.1 * i / fsRec)); }
  }
  return { y, trueIdx: d0 };
}
const names = Object.keys(X.SIGNALS);
const scenarios = [
  ["clean", {}],
  ["noisy (white 0.05 + hum)", { noise: 0.05, hum: 0.05 }],
  ["echoey room (3 reflections)", { echoes: [{ ms: 9, g: 0.6 }, { ms: 23, g: 0.4 }, { ms: 61, g: 0.25 }], noise: 0.03 }],
  ["speech-like babble", { babble: 0.08, noise: 0.03 }],
];
const rates = [[48000, 48000], [48000, 44100], [44100, 48000]];

console.log("signal definitions");
for (const n of names) {
  const t = X.makeSignal(n, 48000), pk = t.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  check(t.starts.length === 8 && pk <= 0.81 && pk > 0.5, n + ": 8 bursts, peak " + pk.toFixed(2) + ", burst " + (t.chirpLen / 48000 * 1000).toFixed(0) + " ms, " + t.durationSec.toFixed(1) + " s");
}
{
  const a = X.makeSignal("sweep120", 48000), b = X.makeTrain(48000);
  check(a.samples.length === b.samples.length && a.samples.every((v, i) => v === b.samples[i]), "sweep120 is bit-identical to the 0.6.9 default train");
  const n1 = X.makeCodedNoise(48000), n2 = X.makeCodedNoise(48000);
  check(n1.every((v, i) => v === n2[i]), "coded noise is deterministic (same seed = same sound on both phones)");
  // same continuous-time waveform at two rates: sample the 48 kHz one at 44.1 kHz positions and compare
  const m1 = X.makeCodedNoise(44100), r = resample(n1, 48000, 44100); let num = 0, d1 = 0, d2 = 0; for (let i = 3000; i < 20000; i++) { num += m1[i] * r[i]; d1 += m1[i] * m1[i]; d2 += r[i] * r[i]; }
  check(num / Math.sqrt(d1 * d2) > 0.99, "coded noise at 44.1 kHz equals the 48 kHz one resampled (correlation " + (num / Math.sqrt(d1 * d2)).toFixed(4) + ")");
}

for (const [sc, opt] of scenarios) {
  console.log("scenario: " + sc);
  for (const n of names) for (const [fp, fr] of rates) {
    const play = X.makeSignal(n, fp), tmpl = X.makeSignal(n, fr), { y, trueIdx } = capture(play.samples, fp, fr, opt);
    const m = X.locateTrain(y, fr, tmpl, { searchLo: 0, searchHi: y.length });
    const errMs = (m.lagSamples - trueIdx) / fr * 1000;
    check(m.ok && Math.abs(errMs) < 1.5, n.padEnd(8) + " play " + fp + " -> rec " + fr + ": " + (m.ok ? "found, error " + errMs.toFixed(2) + " ms, " + m.nBursts + "/8 bursts, snr " + (m.snrDb != null ? m.snrDb.toFixed(1) : "?") + " dB" : "NOT FOUND: " + (m.reasons || []).join("; ")));
  }
}

console.log("harsher: white 0.15 (about 10 dB worse): reported, only noise500 and sweep400 are asserted (longer = more energy)");
for (const n of names) {
  const play = X.makeSignal(n, 48000), { y, trueIdx } = capture(play.samples, 48000, 48000, { noise: 0.15, hum: 0.1, babble: 0.1 });
  const m = X.locateTrain(y, 48000, play, { searchLo: 0, searchHi: y.length }), errMs = (m.lagSamples - trueIdx) / 48000 * 1000;
  console.log("  " + n.padEnd(8) + (m.ok ? "found, error " + errMs.toFixed(2) + " ms, " + m.nBursts + "/8, snr " + m.snrDb.toFixed(1) : "not found: " + (m.reasons || []).join("; ")));
  if (n !== "sweep120") check(m.ok && Math.abs(errMs) < 2, n + " survives the harsher room");
}

console.log("negative controls");
for (const n of names) {
  const tmpl = X.makeSignal(n, 48000), N = 48000 * 12, y = new Float32Array(N); for (let i = 0; i < N; i++) y[i] = 0.05 * gauss() + 0.05 * Math.sin(2 * Math.PI * 120 * i / 48000);
  const m = X.locateTrain(y, 48000, tmpl, { searchLo: 0, searchHi: N });
  check(!m.ok, n + ": pure noise + hum is NOT detected (" + ((m.reasons || [])[0] || "no reason") + ")");
  const z = X.locateTrain(new Float32Array(N), 48000, tmpl, { searchLo: 0, searchHi: N });
  check(!z.ok, n + ": digital silence is NOT detected");
}
for (const a of names) for (const b of names) if (a !== b) {
  const { y } = capture(X.makeSignal(a, 48000).samples, 48000, 48000, { noise: 0.03 });
  const m = X.locateTrain(y, 48000, X.makeSignal(b, 48000), { searchLo: 0, searchHi: y.length });
  check(!m.ok, "a recording of " + a + " is not accepted as " + b + (m.ok ? " (!! lag " + m.lagSamples + ")" : ""));
}

console.log("stage-1 statistics and spectrogram");
{
  const fs = 48000, sil = new Float32Array(fs * 3), s1 = X.recStats(sil, fs);
  check(!s1.live && s1.zeroBlockShare === 1, "digital silence: live=false (zero blocks " + s1.zeroBlockShare + ")");
  const hiss = new Float32Array(fs * 3); for (let i = 0; i < hiss.length; i++) hiss[i] = 0.001 * gauss(); const s2 = X.recStats(hiss, fs);
  check(s2.live && s2.floorDb < -50 && s2.floorDb > -80, "quiet room hiss: live, noise floor " + s2.floorDb.toFixed(1) + " dBFS");
  const v = new Float32Array(fs * 3); for (let i = 0; i < v.length; i++) v[i] = (i > fs && i < 2 * fs ? 0.3 : 0.001) * Math.sin(i * 0.05) + 0.0005 * gauss(); const s3 = X.recStats(v, fs);
  check(s3.maxDb > s3.floorDb + 30 && s3.live, "a loud second above a quiet floor: max " + s3.maxDb.toFixed(1) + ", floor " + s3.floorDb.toFixed(1) + " dBFS");
  const tone = new Float32Array(fs), f0 = 3000; for (let i = 0; i < tone.length; i++) tone[i] = Math.sin(2 * Math.PI * f0 * i / fs);
  const sp = X.spectrogram(tone, fs, { win: 1024, hop: 512, maxHz: 8000 }); let best = 0, row = sp.rows[5]; for (let k = 0; k < row.length; k++) if (row[k] > row[best]) best = k;
  check(Math.abs(best * fs / 1024 - f0) < 60 && sp.rows.length > 50, "spectrogram: a 3 kHz tone peaks at " + (best * fs / 1024).toFixed(0) + " Hz, " + sp.rows.length + " frames x " + sp.bins + " bins");
}
console.log(fails ? "\n" + fails + " FAILED" : "\nall signal tests passed");
process.exit(fails ? 1 : 0);
