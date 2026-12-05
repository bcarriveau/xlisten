// 0.6.12 (review): the capture-timestamp path must work when MediaStreamTrackProcessor delivers 44.1 kHz while the graph runs at 48 kHz.
"use strict";
const AS = require("../www/auto-sync.js");
const X = require("../www/calibrate.js");
let fails = 0; const check = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
const rnd = (() => { let s = 99; return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();
// a capture of `sec` seconds at rate sr, chunked like AudioData (sr/100 frames), first sample at wall time t0Ms, the train starting at startMs
function capture(name, sr, t0Ms, startMs, sec, noise) {
  const tr = X.makeSignal(name, sr), n = Math.round(sec * sr), buf = new Float32Array(n), at = Math.round((startMs - t0Ms) / 1000 * sr);
  for (let i = 0; i < n; i++) buf[i] = (rnd() * 2 - 1) * noise;
  for (let i = 0; i < tr.samples.length && at + i < n; i++) if (at + i >= 0) buf[at + i] += 0.4 * tr.samples[i];
  const chunks = [], step = Math.round(sr / 100);
  for (let o = 0; o < n; o += step) chunks.push({ ts: t0Ms + o / sr * 1000, sr, data: buf.slice(o, Math.min(n, o + step)) });
  return { available: true, chunks, firstLagMs: 0, err: null };
}
for (const name of ["sweep400", "noise500", "sweep120"]) {
  for (const [csr, gsr] of [[44100, 48000], [48000, 48000], [48000, 44100]]) {
    const t0 = 10000, start = 10000 + 1234.5;
    const T = capture(name, csr, t0, start, 9, 0.01);
    const train = X.makeSignal(name, gsr);
    const r = AS.captureArrival(T, train, gsr, start - 50);
    const err = r.ok ? r.perf - start : null;
    check(r.ok && Math.abs(err) <= 1 && r.captureSr === csr && r.graphSr === gsr && r.resampled === (csr !== gsr), name + ": capture " + csr + " Hz vs graph " + gsr + " Hz: found, error " + (err == null ? r.why : err.toFixed(2) + " ms") + (r.resampled ? " (reference rebuilt at the capture rate)" : ""));
  }
}
{ const T = capture("sweep400", 44100, 0, 500, 4, 0.01); T.chunks[5].sr = 48000; const r = AS.captureArrival(T, X.makeSignal("sweep400", 48000), 48000, 450); check(!r.ok && /changed its sample rate/.test(r.why), "a rate change inside one capture is refused: " + r.why); }
console.log(fails ? "\nRESULT: FAIL (" + fails + ")" : "\nRESULT: PASS"); process.exit(fails ? 1 : 0);
