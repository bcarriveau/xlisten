/*
 * calibrate.js - signal processing for one-tap timing calibration (0.6.0).  No DOM, no audio APIs:
 * works in the browser (window.XLCal) and in node (module.exports) so it can be tested with simulated
 * recordings.  See docs/20-chirp-calibration.md.
 *
 *   makeChirp / makeTrain   the known test signal (8 log-sweep bursts, irregular gaps, ~7 s)
 *   locateTrain(rec, fs, train, opts)   where does the train start in a recording, and how sure are we
 *   locateDual(rec, fs, ref, opts)      two copies of a known signal in one recording (radio + phone)
 *   decideOwn / decideDual              turn a measurement into an offset suggestion + confidence
 *   pickMic(devices)                    prefer the built-in microphone over a Bluetooth headset/car mic
 *
 * All lags are in samples of the recording unless the name ends in Sec/Ms.
 */
(function (root) {
  "use strict";

  // ---- FFT (radix 2, in place, Float64) -------------------------------------------------------
  const twCache = {};
  function twiddles(n) {
    if (twCache[n]) return twCache[n];
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { const a = -2 * Math.PI * i / n; cos[i] = Math.cos(a); sin[i] = Math.sin(a); }
    return (twCache[n] = { cos, sin });
  }
  function fft(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    const { cos, sin } = twiddles(n);
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = cos[k], wi = inverse ? -sin[k] : sin[k];
          const a = i + j, b = a + half;
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
  const nextPow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

  // ---- the test signal ---------------------------------------------------------------------------
  const DEFAULTS = { f0: 800, f1: 5500, chirpSec: 0.12, bursts: 8, leadSec: 0.3, tailSec: 0.5,
                     gaps: [0.55, 0.8, 0.65, 0.95, 0.6, 0.85, 0.7], amp: 0.8 };

  // Logarithmic sweep f0 -> f1, Tukey fades (no click), unit peak.
  function makeChirp(fs, o) {
    o = Object.assign({}, DEFAULTS, o || {});
    const n = Math.round(o.chirpSec * fs), T = o.chirpSec, r = o.f1 / o.f0, L = Math.log(r);
    const out = new Float32Array(n), fade = Math.round(0.008 * fs);
    for (let i = 0; i < n; i++) {
      const t = i / fs, ph = 2 * Math.PI * o.f0 * T / L * (Math.pow(r, t / T) - 1);
      let w = 1; if (i < fade) w = 0.5 - 0.5 * Math.cos(Math.PI * i / fade); else if (i > n - fade) w = 0.5 - 0.5 * Math.cos(Math.PI * (n - i) / fade);
      out[i] = Math.sin(ph) * w;
    }
    return out;
  }
  // `bursts` chirps with irregular gaps (so the train has one autocorrelation peak, not a comb).
  function makeTrain(fs, o) {
    o = Object.assign({}, DEFAULTS, o || {});
    const chirp = o.burst || makeChirp(fs, o), starts = [];
    if (o.burst) o.chirpSec = o.burst.length / fs;
    let t = o.leadSec;
    for (let k = 0; k < o.bursts; k++) { starts.push(Math.round(t * fs)); t += o.chirpSec + o.gaps[k % o.gaps.length]; }
    const len = Math.round(t * fs - o.gaps[(o.bursts - 1) % o.gaps.length] * fs + o.tailSec * fs);
    const samples = new Float32Array(len);
    starts.forEach((s) => { for (let i = 0; i < chirp.length && s + i < len; i++) samples[s + i] += chirp[i] * o.amp; });
    return { samples, fs, starts, chirp, chirpLen: chirp.length, length: len, durationSec: len / fs, opts: o, xcorrBand: o.xcorrBand || null, name: o.name || "sweep120" };
  }

  // ---- 0.6.10: selectable test signals (shared by Auto-sync and the stand-alone mic test, www/mic-test.html) ---------------------------------
  // All are a train of 8 identical bursts with the same irregular gaps, found by the same matched filter (one burst, whitened cross
  // spectrum inside the signal's own band).  "sweep120" is the signal Auto-sync has always used and stays the default.
  //   sweep120  120 ms log sweep 800-5500 Hz            (default)
  //   sweep400  400 ms log sweep 400-3000 Hz            (longer, lower: survives speaker/mic filtering and short-burst suppression better, to be tested)
  //   noise500  500 ms band-limited coded noise 300-4000 Hz: 2 Hz-spaced sinusoids with seeded random phases.  Defined in continuous time
  //             (not as sampled noise), so two phones with different sample rates play and expect the SAME sound.
  const SIGNALS = {
    sweep120: { label: "Short sweep 120 ms, 800\u20135500 Hz (the current Auto-sync signal)", lo: 800, hi: 5500 },
    sweep400: { label: "Long sweep 400 ms, 400\u20133000 Hz", lo: 400, hi: 3000 },
    noise500: { label: "Coded noise 500 ms, 300\u20134000 Hz (matched filter)", lo: 300, hi: 4000 },
  };
  function makeCodedNoise(fs, o) {
    o = Object.assign({ sec: 0.5, f0: 300, f1: 4000, seed: 20260101, step: 2 }, o || {});
    const n = Math.round(o.sec * fs), out = new Float64Array(n), fade = Math.round(0.008 * fs);
    let seed = o.seed >>> 0; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    for (let f = Math.ceil(o.f0 / o.step) * o.step; f <= o.f1; f += o.step) {
      const ph = 2 * Math.PI * rnd(), w = 2 * Math.PI * f / fs, c = 2 * Math.cos(w);
      // sin(w k + ph) by the two-term recurrence y[k] = 2 cos(w) y[k-1] - y[k-2]
      let y1 = Math.sin(ph - w), y0 = Math.sin(ph);
      out[0] += y0;
      for (let k = 1; k < n; k++) { const y = c * y0 - y1; out[k] += y; y1 = y0; y0 = y; }
    }
    let pk = 0; for (let i = 0; i < n; i++) { let w = 1; if (i < fade) w = 0.5 - 0.5 * Math.cos(Math.PI * i / fade); else if (i > n - fade) w = 0.5 - 0.5 * Math.cos(Math.PI * (n - i) / fade); out[i] *= w; pk = Math.max(pk, Math.abs(out[i])); }
    const r = new Float32Array(n); for (let i = 0; i < n; i++) r[i] = out[i] / pk;
    return r;
  }
  function makeSignal(name, fs, o) {
    if (!name || name === "sweep120") return makeTrain(fs, o);
    if (name === "sweep400") return makeTrain(fs, Object.assign({ f0: 400, f1: 3000, chirpSec: 0.4, name, xcorrBand: [320, 3600] }, o || {}));
    if (name === "noise500") return makeTrain(fs, Object.assign({ burst: makeCodedNoise(fs), name, xcorrBand: [250, 4500] }, o || {}));
    throw new Error("unknown test signal " + name);
  }

  // A long "marker" for FPP to play (tools/make-marker.js): chirps whose spacing is searched (seeded, so always the same file)
  // so that no time shift of up to +-1.2 s lines up more than two bursts: the phone/radio delay can then never be mistaken for a
  // neighbouring burst.  Returns { samples, starts (seconds), maxCoincidences }.
  function makeMarker(fs, sec, o) {
    o = Object.assign({ tolMs: 12, maxShiftSec: 1.2, seed: 7, tries: 4000 }, DEFAULTS, o || {});
    const chirp = makeChirp(fs, o);
    let seed = o.seed >>> 0; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const score = (T) => { const cnt = {}; let worst = 0; for (let a = 0; a < T.length; a++) for (let b = 0; b < a; b++) { const d = T[a] - T[b]; if (d > 0.02 && d <= o.maxShiftSec) { const k = Math.round(d / (o.tolMs / 1000)); cnt[k] = (cnt[k] || 0) + 1; } } for (const k in cnt) worst = Math.max(worst, cnt[k]); return worst; };
    let best = null, bestScore = 1e9;
    for (let n = 0; n < o.tries && bestScore > 2; n++) {
      const T = []; let t = 0.3; while (t + o.chirpSec + 0.3 < sec) { T.push(t); t += o.chirpSec + 0.25 + rnd() * 0.75; }
      const sc = score(T); if (sc < bestScore) { best = T; bestScore = sc; }
    }
    const out = new Float32Array(Math.round(sec * fs));
    best.forEach((t) => { const s0 = Math.round(t * fs); for (let i = 0; i < chirp.length && s0 + i < out.length; i++) out[s0 + i] += chirp[i] * 0.8; });
    return { samples: out, starts: best, maxCoincidences: bestScore };
  }

  // ---- correlation -----------------------------------------------------------------------------------
  // c[n] = sum_m ref[m] * rec[n + m], n = 0 .. rec.length - ref.length, computed in the frequency domain with the
  // cross spectrum whitened by |C|^beta inside [fLo, fHi] (beta 1 = PHAT, 0 = plain matched filter).
  function xcorr(rec, ref, fs, o) {
    o = Object.assign({ beta: 0.6, fLo: 600, fHi: 6500 }, o || {});
    const N = nextPow2(rec.length + ref.length);
    const ar = new Float64Array(N), ai = new Float64Array(N), br = new Float64Array(N), bi = new Float64Array(N);
    for (let i = 0; i < rec.length; i++) ar[i] = rec[i];
    for (let i = 0; i < ref.length; i++) br[i] = ref[i];
    fft(ar, ai, false); fft(br, bi, false);
    const kLo = Math.floor(o.fLo / fs * N), kHi = Math.ceil(o.fHi / fs * N), taper = Math.max(2, Math.round(300 / fs * N));
    // C = A * conj(B), whitened, band limited (Hermitian symmetric so the result is real)
    let mean = 0, cnt = 0;
    for (let k = kLo; k <= kHi && k < N / 2; k++) { mean += Math.hypot(ar[k], ai[k]) * Math.hypot(br[k], bi[k]); cnt++; }
    const eps = 1e-3 * (mean / Math.max(1, cnt)) + 1e-30;
    const cr = new Float64Array(N), ci = new Float64Array(N);
    for (let k = kLo; k <= kHi && k < N / 2; k++) {
      let xr = ar[k] * br[k] + ai[k] * bi[k], xi = ai[k] * br[k] - ar[k] * bi[k];
      const mag = Math.hypot(xr, xi);
      const g = 1 / Math.pow(mag + eps, o.beta);
      let w = 1; if (k < kLo + taper) w = (k - kLo) / taper; else if (k > kHi - taper) w = (kHi - k) / taper;
      xr *= g * w; xi *= g * w;
      cr[k] = xr; ci[k] = xi; cr[N - k] = xr; ci[N - k] = -xi;
    }
    fft(cr, ci, true);
    const n = rec.length - ref.length + 1;
    return n > 0 ? cr.subarray(0, n) : new Float64Array(0);
  }
  // robust noise scale of the correlation (sigma from the median absolute deviation)
  function robustSigma(c, from, to) {
    from = Math.max(0, from | 0); to = Math.min(c.length, to | 0);
    const step = Math.max(1, Math.floor((to - from) / 4000)), v = [];
    for (let i = from; i < to; i += step) v.push(c[i]);
    if (v.length < 8) return 1;
    v.sort((a, b) => a - b);
    const med = v[v.length >> 1];
    const dev = v.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
    return Math.max(1e-30, 1.4826 * dev[dev.length >> 1]);
  }
  function parabola(c, i) {
    if (i <= 0 || i >= c.length - 1) return i;
    const a = c[i - 1], b = c[i], d = c[i + 1], den = a - 2 * b + d;
    return Math.abs(den) < 1e-30 ? i : i + 0.5 * (a - d) / den;
  }
  // Highest |c| in [lo, hi]; returns { i (fractional), z, raw }.  Leading-edge rule: an earlier local maximum within
  // `lead` samples that is at least `leadFrac` as strong (and more than 0.8 ms before, i.e. not the same pulse) is the
  // direct sound; the stronger one is a reflection.
  function peakIn(c, sigma, lo, hi, lead, leadFrac, minSepSamples) {
    lo = Math.max(1, Math.floor(lo)); hi = Math.min(c.length - 2, Math.ceil(hi));
    let bi = -1, bv = 0;
    for (let i = lo; i <= hi; i++) { const v = Math.abs(c[i]); if (v > bv) { bv = v; bi = i; } }
    if (bi < 0) return null;
    if (lead > 0) {
      const sep = minSepSamples || 40;
      for (let i = Math.max(lo, bi - lead); i < bi - sep; i++) {
        const v = Math.abs(c[i]);
        if (v >= leadFrac * bv && v >= Math.abs(c[i - 1]) && v >= Math.abs(c[i + 1])) { bi = i; bv = v; break; }
      }
    }
    return { i: parabola(c, bi), z: bv / sigma, raw: bi };
  }

  // ---- decimation (the signal lives below 6.5 kHz; correlating at ~16 kHz is 3x cheaper) ---------------------
  function decimate(x, f) {
    if (f <= 1) return x;
    const taps = 16 * f + 1, h = new Float64Array(taps), fc = 0.45 / f, mid = (taps - 1) / 2;   // cut-off 0.45 of the new Nyquist-ish
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const t = k - mid, sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
      h[k] = sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * k / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * k / (taps - 1)));
      sum += h[k];
    }
    for (let k = 0; k < taps; k++) h[k] /= sum;
    const n = Math.floor(x.length / f), out = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const c = j * f; let acc = 0;
      const k0 = Math.max(0, mid - c), k1 = Math.min(taps - 1, x.length - 1 - c + mid);
      for (let k = k0; k <= k1; k++) acc += h[k] * x[c + k - mid];
      out[j] = acc;
    }
    return out;
  }

  // ---- where is the train in the recording? ------------------------------------------------------
  // Correlate with ONE chirp, find the strong peaks, and look for the placement of the 8-burst pattern (irregular gaps,
  // so it is unique) that explains the most of them.  A single-chirp correlation is not smeared by a recording clock that
  // runs a few hundred ppm fast or slow, and a dropout only costs the bursts inside it.
  // opts.searchLo/searchHi: allowed lag range of the train start (samples of rec).  Returns the lag of the train start
  // (samples of rec, fractional), the matched bursts and the numbers the decision uses.
  function locateTrain(recIn, fsIn, trainIn, o) {
    o = Object.assign({ searchLo: 0, searchHi: Infinity, zMin: 8, beta: 0.6, leadFrac: 0.5, maxSkewPpm: 400, topK: 48, rivalEarlier: 0.4, rivalLater: 0.9 }, o || {});
    const f = Math.max(1, Math.floor(fsIn / 14000)), fs = fsIn / f;
    const rec = decimate(recIn, f), ch = decimate(trainIn.chirp, f);
    const starts = trainIn.starts.map((s) => s / f);
    const out = { ok: false, lagSamples: null, trainZ: 0, reasons: [], bursts: [], nBursts: 0, spreadMs: null, snrDb: null, skewPpm: null, fs: fsIn, peak: peakLevel(recIn) };
    const c = xcorr(rec, ch, fs, Object.assign({ beta: o.beta }, trainIn.xcorrBand ? { fLo: trainIn.xcorrBand[0], fHi: Math.min(trainIn.xcorrBand[1], 0.45 * fs) } : {}));   // 0.6.10: other signals correlate in their own band; the default keeps 600-6500 Hz
    if (!c.length) { out.reasons.push("recording shorter than the test signal"); return out; }
    const sigma = robustSigma(c, 0, c.length), lead = Math.round(0.02 * fs), sep = Math.round(0.0008 * fs);
    // candidate peaks: local maxima above zMin, thinned to the strongest topK (>= 3 ms apart)
    const cand = [], thr = o.zMin * sigma;
    for (let i = 2; i < c.length - 2; i++) {
      const v = Math.abs(c[i]);
      if (v >= thr && v >= Math.abs(c[i - 1]) && v >= Math.abs(c[i + 1]) && v >= Math.abs(c[i - 2]) && v >= Math.abs(c[i + 2])) cand.push({ i, v });
    }
    cand.sort((a, b) => b.v - a.v);
    const kept = []; const nms = Math.round(0.003 * fs);
    for (const q of cand) { if (kept.length >= o.topK) break; if (!kept.some((k) => Math.abs(k.i - q.i) < nms)) kept.push(q); }
    if (!kept.length) { out.reasons.push("no beeps heard"); return out; }
    const tolAt = (dist) => 0.0015 * fs + o.maxSkewPpm * 1e-6 * Math.abs(dist);
    let best = null; const hyps = [];
    for (const a of kept) for (let j = 0; j < starts.length; j++) {
      const t0 = a.i - starts[j];
      if (t0 < o.searchLo / f - 0.05 * fs || t0 > o.searchHi / f + 0.05 * fs) continue;
      let score = 0, n = 0, pw = 0;
      for (let k = 0; k < starts.length; k++) {
        const pred = t0 + starts[k], tol = tolAt(starts[k] - starts[j]);
        let m = 0;
        for (const q of kept) if (Math.abs(q.i - pred) <= tol && q.v > m) m = q.v;
        if (m > 0) { n++; score += Math.min(m / sigma, 200); pw += m / sigma; }   // pw: uncapped, so a loud rival is not hidden by the cap
      }
      hyps.push({ t0, n, score, pw });
      if (!best || n > best.n || (n === best.n && score > best.score)) best = { t0, n, score, anchor: a.i, j };
    }
    if (!best || best.n < 3) { out.reasons.push("beeps not found in the expected pattern"); out.nBursts = best ? best.n : 0; return out; }
    {   // 0.6.5: the best few distinct alignments (for the Details readout: is there a later/earlier peak that also looks like the beeps?)
      const alts = [];
      for (const h of hyps.slice().sort((x, y) => y.n - x.n || y.pw - x.pw)) { if (h.n < 3) break; if (!alts.some((q) => Math.abs(q.t0 - h.t0) < 0.04 * fs)) alts.push(h); if (alts.length >= 3) break; }
      out.alts = alts.map((h) => ({ dMs: Math.round((h.t0 - best.t0) / fs * 1000), n: h.n, pw: Math.round(h.pw) }));
    }
    // Ambiguity: a second, clearly separate (> 40 ms) alignment of the whole train that matches almost as well means the
    // measurement could be a reflection or a repeat rather than the direct sound.  An EARLIER rival is the dangerous one.
    {
      let rival = null;
      for (const h of hyps) if (Math.abs(h.t0 - best.t0) > 0.04 * fs && h.n >= Math.max(5, best.n - 1) && (!rival || h.pw > rival.pw)) rival = h;
      if (rival) {
        const bestPw = (hyps.find((h) => h.t0 === best.t0 && h.n === best.n && h.score === best.score) || best).pw, ratio = rival.pw / Math.max(1e-9, bestPw), earlier = rival.t0 < best.t0;
        out.rivalRatio = ratio; out.rivalDeltaMs = (rival.t0 - best.t0) / fs * 1000;
        if (ratio >= (earlier ? o.rivalEarlier : o.rivalLater)) {
          out.ambiguous = true; out.nBursts = best.n;
          out.reasons.push("two different delays fit the beeps almost equally well (" + Math.round(out.rivalDeltaMs) + " ms apart: echoes, or a repeating sound), so I can't tell which one is the direct sound");
          return out;
        }
      }
    }
    // refine: per burst, the direct (earliest strong) peak near the prediction, then a robust line t = T0 + (1+eps) * start
    let t0 = best.t0, eps = 0, pts = [];
    for (let pass = 0; pass < 2; pass++) {
      pts = [];
      starts.forEach((s, k) => {
        const pred = t0 + (1 + eps) * s, tol = tolAt(s - starts[best.j]) + 0.002 * fs;
        const p = peakIn(c, sigma, pred - tol - lead, pred + tol, lead, o.leadFrac, sep);   // look back `lead` for the direct sound before an echo
        if (p && p.z >= 6) pts.push({ k, s, t: p.i, z: p.z });
      });
      if (pts.length < 3) break;
      if (pts.length >= 5) {                                        // least squares with one outlier-rejection pass
        const fit = (P) => { const mx = P.reduce((a, q) => a + q.s, 0) / P.length, my = P.reduce((a, q) => a + q.t, 0) / P.length; let sxy = 0, sxx = 0; P.forEach((q) => { sxy += (q.s - mx) * (q.t - my); sxx += (q.s - mx) * (q.s - mx); }); const sl = sxx > 0 ? sxy / sxx : 1; return { sl, ic: my - sl * mx }; };
        let L = fit(pts); let res = pts.map((q) => q.t - (L.ic + L.sl * q.s));
        const keep = pts.filter((q, i) => Math.abs(res[i]) < 0.0015 * fs + 2e-4 * fs);
        if (keep.length >= 5 && keep.length < pts.length) { pts = keep; L = fit(pts); }
        t0 = L.ic; eps = Math.max(-o.maxSkewPpm * 1e-6, Math.min(o.maxSkewPpm * 1e-6, L.sl - 1));
        out.skewPpm = (L.sl - 1) * 1e6;
      } else { const m = pts.map((q) => q.t - q.s).sort((a, b) => a - b)[pts.length >> 1]; t0 = m; }
    }
    if (pts.length < 3) { out.reasons.push("beeps not found in the expected pattern"); out.nBursts = pts.length; return out; }
    const resid = pts.map((q) => q.t - (t0 + (1 + eps) * q.s));
    const adev = resid.map(Math.abs).sort((a, b) => a - b);
    out.nBursts = pts.length;
    out.bursts = pts.map((q, i) => ({ k: q.k, residMs: resid[i] / fs * 1000, z: q.z }));
    out.spreadMs = adev[adev.length >> 1] / fs * 1000;
    out.trainZ = pts.map((q) => q.z).sort((a, b) => a - b)[pts.length >> 1];
    // 0.6.8: a delay that CHANGED during the recording (e.g. a 165 ms Bluetooth step) has no single answer.  Per beep: the strongest
    // peak within +-300 ms but away from the fitted delay; if, for some beeps but not all, it is clearly stronger than the peak at the fitted
    // delay and those beeps agree on one displacement, the recording holds two delays: refuse instead of returning a mixture.
    {
      const W = Math.round(0.3 * fs), ex = Math.round(0.015 * fs), tol = Math.round(0.004 * fs), disp = [];
      const zMinStep = Math.max(o.zMin, 0.5 * out.trainZ);
      starts.forEach((s, k) => {
        const pred = Math.round(t0 + (1 + eps) * s); let on = 0, offV = 0, offI = -1;
        for (let i = Math.max(0, pred - W); i <= Math.min(c.length - 1, pred + W); i++) {
          const v = Math.abs(c[i]) / sigma, d = i - pred;
          if (Math.abs(d) <= tol) { if (v > on) on = v; } else if (Math.abs(d) >= ex && v > offV) { offV = v; offI = d; }
        }
        if (offV >= zMinStep && offV >= 1.5 * Math.max(on, 1e-9)) disp.push({ k, dMs: offI / fs * 1000, z: offV, on });
      });
      let cl = null;
      for (const a of disp) { const g = disp.filter((b) => Math.abs(b.dMs - a.dMs) <= 6); if (!cl || g.length > cl.length) cl = g; }
      out.displaced = disp.map((q) => ({ k: q.k, dMs: Math.round(q.dMs), z: Math.round(q.z), onZ: Math.round(q.on) }));
      if (cl && cl.length >= 2 && cl.length <= starts.length - 2) {
        const dm = cl.reduce((a, q) => a + q.dMs, 0) / cl.length;
        out.delayStep = true; out.delayStepMs = Math.round(dm); out.nBursts = pts.length;
        out.reasons.push("the delay changed by about " + Math.round(dm) + " ms during the beeps (beeps " + cl.map((q) => q.k + 1).join(", ") + " moved), so there is no single answer: nothing was measured");
        return out;
      }
    }
    out.lagSamples = t0 * f;
    out.snrDb = estimateSnr(recIn, fsIn, out.lagSamples, trainIn);
    out.ok = true;
    return out;
  }
  function rmsOf(a, i0, i1) { i0 = Math.max(0, i0 | 0); i1 = Math.min(a.length, i1 | 0); let s = 0; for (let i = i0; i < i1; i++) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); }
  function estimateSnr(rec, fs, lag, train) {
    if (!(lag >= 0)) return null;
    let sig = 0, k = 0;
    train.starts.forEach((s) => { const i0 = Math.round(lag + s); if (i0 + train.chirpLen < rec.length) { sig += rmsOf(rec, i0, i0 + train.chirpLen); k++; } });
    sig = k ? sig / k : 0;
    // noise: the gaps between bursts (skip 0.15 s after each burst for reverb), rms of the quietest third of 50 ms blocks
    const blocks = [], B = Math.round(0.05 * fs);
    for (let i = 0; i + B < train.length; i += B) {
      const i0 = Math.round(lag) + i; if (i0 < 0 || i0 + B > rec.length) continue;
      let near = false; for (const s of train.starts) if (i > s - 0.02 * fs && i < s + train.chirpLen + 0.25 * fs) { near = true; break; }
      if (!near) blocks.push(rmsOf(rec, i0, i0 + B));
    }
    if (!blocks.length || sig <= 0) return null;
    blocks.sort((a, b) => a - b);
    const noise = Math.max(1e-9, blocks[Math.floor(blocks.length / 2)]);
    return 20 * Math.log10(sig / noise);
  }
  // ---- 0.6.11: the capture-timestamp measurement ------------------------------------------------------------------------------------------------
  // Real data (Android 10, Chrome 158, Bluetooth speaker; the mic test of 0.6.10): the loop "scheduled start -> heard", timed with the capture
  // timestamps of MediaStreamTrackProcessor, was 38 ms on the phone's own speaker and 332 ms on Bluetooth, the same for all three test signals.
  // Chrome's own output claim cannot be used while the microphone is open (8 ms during the Bluetooth run: call mode), and the Web Audio graph clock
  // carries the microphone's input buffering and the 800-5500 Hz sweep is biased on a call-mode link.  So:
  //   differential D = Bluetooth loop - speaker loop           (the delay Bluetooth adds, microphone path cancelled; 332 - 38 = 294)
  //   total T        = D + the speaker's own output claim      (Chrome's claim on the phone speaker, read BEFORE the mic opened, is trustworthy there)
  //   claim check    = T - the Bluetooth claim read from normal playback BEFORE the mic opened
  // < confirmMs apart: Chrome's estimate is already right (nothing changed); otherwise T becomes the verified total (calibrated mode).
  // readings: [{signal, loopMs, nBursts, graphLoopMs}], base: {loopMs, claimMs, graphLoopMs}, preClaim: {ms, stable, src} | null.
  const CAP_LIMITS = { agreeMs: 10, closeMs: 5, confirmMs: 25, crossMs: 50, minBursts: 6, maxLoopMs: 1500, maxTotalMs: 700, minTotalMs: -50, baseMaxLoopMs: 400 };
  const capGood = (readings, o) => (readings || []).filter((r) => r && isFinite(r.loopMs) && r.loopMs > 0 && r.loopMs < o.maxLoopMs && (r.nBursts == null || r.nBursts >= o.minBursts));
  // the closest pair of readings (from two different signals when asked)
  function capPair(good, needTwoSignals) {
    let pair = null;
    for (let i = 0; i < good.length; i++) for (let j = i + 1; j < good.length; j++) {
      if (needTwoSignals && good[i].signal === good[j].signal) continue;
      const d = Math.abs(good[i].loopMs - good[j].loopMs); if (!pair || d < pair.d) pair = { a: good[i], b: good[j], d };
    }
    return pair;
  }
  function pickCapturePair(readings, needTwoSignals, o) { o = Object.assign({}, CAP_LIMITS, o || {}); const g = capGood(readings, o); return { good: g, pair: g.length >= 2 ? capPair(g, !!needTwoSignals) : null }; }
  function decideCapture(inp, o) {
    o = Object.assign({}, CAP_LIMITS, o || {});
    const R = { ok: false, level: "low", action: "none", reasons: [], needBaseline: false, loopMs: null, spreadMs: null, differentialMs: null, totalMs: null, claimDiffMs: null, preClaimMs: null, crossCheck: null };
    if (!inp.base || !isFinite(inp.base.loopMs)) { R.needBaseline = true; R.reasons.push("this phone's speaker baseline is missing (do the one-time speaker step first)"); return R; }   // 0.6.12: checked first
    const good = capGood(inp.readings, o);
    R.nGood = good.length;
    if (good.length < 2) { R.reasons.push(good.length ? "only one clean capture-timestamp reading (" + Math.round(good[0].loopMs) + " ms): two are needed" : "no clean capture-timestamp reading"); return R; }
    const pair = capPair(good, !!inp.needTwoSignals);
    if (!pair) { R.reasons.push("two readings from two DIFFERENT test signals are needed and only one signal was heard cleanly"); return R; }
    R.spreadMs = pair.d; R.readings = good.map((r) => ({ signal: r.signal, loopMs: Math.round(r.loopMs * 10) / 10 }));
    if (pair.d > o.agreeMs) { R.reasons.push("the readings disagree (" + good.map((r) => (r.signal ? r.signal + " " : "") + Math.round(r.loopMs) + " ms").join(", ") + "): noise, movement or an unsteady link. Nothing was changed"); return R; }
    R.loopMs = (pair.a.loopMs + pair.b.loopMs) / 2; R.signals = [pair.a.signal, pair.b.signal];
    const base = inp.base;
    if (base.loopMs > o.baseMaxLoopMs) { R.needBaseline = true; R.reasons.push("the saved speaker baseline (" + Math.round(base.loopMs) + " ms) is too long to be the phone's own speaker: measure it again with Bluetooth off"); return R; }
    R.baseLoopMs = base.loopMs;
    R.differentialMs = R.loopMs - base.loopMs;
    R.baseClaimKnown = isFinite(base.claimMs);
    R.totalMs = R.differentialMs + (R.baseClaimKnown ? base.claimMs : 0);
    if (!R.baseClaimKnown) R.reasons.push("the speaker's own output delay was not recorded with the baseline, so the total is the differential alone");
    if (R.totalMs < o.minTotalMs || R.totalMs > o.maxTotalMs) { R.reasons.push("the measured delay (" + Math.round(R.totalMs) + " ms) is outside what is plausible"); return R; }
    // cross-check with the older Web Audio graph-clock detector (same signals): its Bluetooth - speaker differential should be about the same
    if (pair.a.graphLoopMs != null && pair.b.graphLoopMs != null && base.graphLoopMs != null) {
      const gd = (pair.a.graphLoopMs + pair.b.graphLoopMs) / 2 - base.graphLoopMs;
      R.crossCheck = { graphDifferentialMs: gd, diffMs: gd - R.differentialMs, consistent: Math.abs(gd - R.differentialMs) <= o.crossMs };
      if (!R.crossCheck.consistent) R.reasons.push("the Web Audio graph detector reads " + Math.round(gd) + " ms for the same differential (" + Math.round(Math.abs(gd - R.differentialMs)) + " ms apart): its clock includes the microphone's buffering; the capture-timestamp value is used");
    } else R.crossCheck = { graphDifferentialMs: null, diffMs: null, consistent: null };
    const pc = inp.preClaim;
    // 0.6.12: compare only with a claim from the SAME route class (Bill: the reading before the mic was 53 ms = the phone speaker, playback had not reached Bluetooth yet)
    const clsOf = (ms) => (ms >= 90 ? "bt" : "local"), mCls = R.totalMs >= 130 || R.differentialMs >= 80 ? "bt" : "local";
    R.measuredClass = mCls;
    if (pc && isFinite(pc.ms) && clsOf(pc.ms) !== mCls) { R.preClaimOtherClassMs = pc.ms; R.noCompare = "no Chrome " + (mCls === "bt" ? "Bluetooth" : "speaker") + " reading to compare yet (the reading before the mic, " + Math.round(pc.ms) + " ms, was from the " + (clsOf(pc.ms) === "bt" ? "Bluetooth" : "phone speaker") + " route)"; R.reasons.push(R.noCompare); }
    else if (pc && isFinite(pc.ms)) { R.preClaimMs = pc.ms; R.preClaimStable = pc.stable !== false; R.preClaimSrc = pc.src || null; R.claimDiffMs = R.totalMs - pc.ms; }
    const tidy = Math.round(R.totalMs);
    R.ok = true;
    R.action = R.claimDiffMs != null && Math.abs(R.claimDiffMs) < o.confirmMs ? "confirmed" : "apply";
    if (R.action === "apply") R.applyTotalMs = tidy;
    const strong = pair.d <= o.closeMs && (pair.a.nBursts == null || (pair.a.nBursts >= 7 && pair.b.nBursts >= 7)) && !(R.crossCheck && R.crossCheck.consistent === false) && R.preClaimMs != null && R.preClaimStable;
    R.level = strong ? "high" : "ok";
    if (!pc) R.reasons.push("no claim from normal playback was available before the microphone opened (start listening first for a better comparison)");
    else if (R.preClaimMs != null && !R.preClaimStable) R.reasons.push("the claim before the microphone opened was not steady (range " + (pc.rangeMs != null ? pc.rangeMs + " ms" : "?") + ")");
    if (inp.callShiftMs != null && Math.abs(inp.callShiftMs) > 40) R.callMode = true;
    return R;
  }


  // 0.6.14: Direct Auto-sync.  The measured total IS the capture-timestamp loop (heard - scheduled start), no speaker baseline required.
  // Bill's JBL: loop ~332 ms vs Chrome ~300; two-step was ~324 (loop 332 - speaker 38 + speaker claim 30).  When a baseline exists both answers are logged.
  function decideDirect(inp, o) {
    o = Object.assign({}, CAP_LIMITS, o || {});
    const R = { ok: false, level: "low", action: "none", reasons: [], method: "direct", needBaseline: false, loopMs: null, spreadMs: null, totalMs: null, claimDiffMs: null, preClaimMs: null, crossCheck: null };
    const good = capGood(inp.readings, o);
    R.nGood = good.length;
    if (good.length < 2) { R.reasons.push(good.length ? "only one clean capture-timestamp reading (" + Math.round(good[0].loopMs) + " ms): two are needed" : "no clean capture-timestamp reading"); return R; }
    const pair = capPair(good, !!inp.needTwoSignals);
    if (!pair) { R.reasons.push("two readings from two DIFFERENT test signals are needed and only one signal was heard cleanly"); return R; }
    R.spreadMs = pair.d; R.readings = good.map((r) => ({ signal: r.signal, loopMs: Math.round(r.loopMs * 10) / 10 }));
    if (pair.d > o.agreeMs) { R.reasons.push("the readings disagree (" + good.map((r) => (r.signal ? r.signal + " " : "") + Math.round(r.loopMs) + " ms").join(", ") + "): noise, movement or an unsteady link. Nothing was changed"); return R; }
    R.loopMs = (pair.a.loopMs + pair.b.loopMs) / 2; R.signals = [pair.a.signal, pair.b.signal];
    R.totalMs = R.loopMs;   // the absolute round-trip, no baseline subtracted
    if (R.totalMs < o.minTotalMs || R.totalMs > o.maxTotalMs) { R.reasons.push("the measured delay (" + Math.round(R.totalMs) + " ms) is outside what is plausible"); return R; }
    const base = inp.base;
    if (base && isFinite(base.loopMs) && base.loopMs >= 0 && base.loopMs <= o.baseMaxLoopMs) {
      R.baseLoopMs = base.loopMs; R.baseClaimKnown = isFinite(base.claimMs);
      R.differentialMs = R.loopMs - base.loopMs;
      R.twoStepMs = R.differentialMs + (R.baseClaimKnown ? base.claimMs : 0);
      R.directVsTwoStepMs = R.totalMs - R.twoStepMs;
      R.reasons.push("fine-tune baseline present: direct " + Math.round(R.totalMs) + " ms vs two-step " + Math.round(R.twoStepMs) + " ms (difference " + (R.directVsTwoStepMs > 0 ? "+" : "") + Math.round(R.directVsTwoStepMs) + " ms); Auto-sync used the direct number");
    }
    if (pair.a.graphLoopMs != null && pair.b.graphLoopMs != null) {
      const g = (pair.a.graphLoopMs + pair.b.graphLoopMs) / 2;
      R.crossCheck = { graphLoopMs: g, diffMs: g - R.loopMs, consistent: Math.abs(g - R.loopMs) <= o.crossMs };
      if (!R.crossCheck.consistent) R.reasons.push("the Web Audio graph detector reads " + Math.round(g) + " ms for the same loop (" + Math.round(Math.abs(g - R.loopMs)) + " ms apart from the capture timestamps)");
    } else R.crossCheck = { graphLoopMs: null, diffMs: null, consistent: null };
    const pc = inp.preClaim, clsOf = (ms) => (ms >= 90 ? "bt" : "local"), mCls = R.totalMs >= 90 ? "bt" : "local";
    R.measuredClass = mCls;
    if (pc && isFinite(pc.ms) && clsOf(pc.ms) !== mCls) { R.preClaimOtherClassMs = pc.ms; R.noCompare = "no Chrome " + (mCls === "bt" ? "Bluetooth" : "speaker") + " reading to compare yet (the reading before the mic, " + Math.round(pc.ms) + " ms, was from the " + (clsOf(pc.ms) === "bt" ? "Bluetooth" : "phone speaker") + " route)"; R.reasons.push(R.noCompare); }
    else if (pc && isFinite(pc.ms)) { R.preClaimMs = pc.ms; R.preClaimStable = pc.stable !== false; R.preClaimSrc = pc.src || null; R.claimDiffMs = R.totalMs - pc.ms; }
    const tidy = Math.round(R.totalMs);
    R.ok = true;
    R.action = R.claimDiffMs != null && Math.abs(R.claimDiffMs) < o.confirmMs ? "confirmed" : "apply";
    if (R.action === "apply") R.applyTotalMs = tidy;
    const strong = pair.d <= o.closeMs && (pair.a.nBursts == null || (pair.a.nBursts >= 7 && pair.b.nBursts >= 7)) && !(R.crossCheck && R.crossCheck.consistent === false) && R.preClaimMs != null && R.preClaimStable;
    R.level = strong ? "high" : "ok";
    if (!pc) R.reasons.push("no claim from normal playback was available before the microphone opened (start listening first for a better comparison)");
    else if (R.preClaimMs != null && !R.preClaimStable) R.reasons.push("the claim before the microphone opened was not steady (range " + (pc.rangeMs != null ? pc.rangeMs + " ms" : "?") + ")");
    if (inp.callShiftMs != null && Math.abs(inp.callShiftMs) > 40) R.callMode = true;
    return R;
  }

  // ---- 0.6.10: what did the microphone actually deliver?  (stage 1 of the mic test) ---------------------------------------------------------
  // Block RMS in dBFS over 50 ms blocks: the loudest block, the median ("typical") and the 10th percentile ("noise floor"), the peak,
  // the share of all-zero blocks (a muted / dead input) and of clipped samples.
  function recStats(rec, fs) {
    const B = Math.max(1, Math.round(0.05 * fs)), v = []; let zero = 0, clip = 0, pk = 0;
    for (let i = 0; i + B <= rec.length; i += B) { let s = 0, z = true; for (let k = i; k < i + B; k++) { const x = rec[k]; s += x * x; if (x !== 0) z = false; const a = Math.abs(x); if (a > pk) pk = a; if (a >= 0.999) clip++; } if (z) zero++; v.push(Math.sqrt(s / B)); }
    const db = (x) => 20 * Math.log10(Math.max(x, 1e-9)), sorted = v.slice().sort((a, b) => a - b), at = (q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0;
    return { blocks: v.length, seconds: rec.length / fs, peak: pk, peakDb: db(pk), maxDb: db(at(1)), medianDb: db(at(0.5)), floorDb: db(at(0.1)), zeroBlockShare: v.length ? zero / v.length : 1, clipped: clip,
             live: v.length > 0 && at(1) > 3e-4 && zero / v.length < 0.9 };   // received real samples: something above -70 dBFS, not mostly digital silence
  }
  // Simple magnitude spectrogram: Hann window `win` samples, hop `hop`; rows = time, columns = bins 0..maxHz.  Values in dB relative to the loudest cell.
  function spectrogram(rec, fs, o) {
    o = Object.assign({ win: 1024, hop: 512, maxHz: 8000, maxFrames: 1200 }, o || {});
    let hop = o.hop; const frames0 = Math.floor((rec.length - o.win) / hop) + 1; if (frames0 > o.maxFrames) hop = Math.ceil((rec.length - o.win) / (o.maxFrames - 1));
    const nF = Math.max(0, Math.floor((rec.length - o.win) / hop) + 1), bins = Math.min(o.win / 2, Math.floor(o.maxHz / fs * o.win)), hann = new Float64Array(o.win);
    for (let i = 0; i < o.win; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (o.win - 1));
    const rows = []; let mx = 1e-12; const re = new Float64Array(o.win), im = new Float64Array(o.win);
    for (let f = 0; f < nF; f++) {
      const s0 = f * hop; for (let i = 0; i < o.win; i++) { re[i] = rec[s0 + i] * hann[i]; im[i] = 0; }
      fft(re, im, false); const row = new Float32Array(bins); for (let k = 0; k < bins; k++) { const m = Math.hypot(re[k], im[k]); row[k] = m; if (m > mx) mx = m; } rows.push(row);
    }
    for (const row of rows) for (let k = 0; k < row.length; k++) row[k] = 20 * Math.log10(Math.max(row[k], 1e-12) / mx);
    return { rows, bins, hz: bins / o.win * fs, hop, win: o.win, fs, frameSec: hop / fs };
  }
  const peakLevel = (rec) => { let m = 0; for (let i = 0; i < rec.length; i++) { const v = Math.abs(rec[i]); if (v > m) m = v; } return m; };

  // ---- radio / speakers + phone: told apart by muting the phone halfway ---------------------------------------
  // The mic hears the reference (FM radio, show speakers: ~0 delay) AND the phone, both playing the same known sound.
  // Room echoes make a "second peak" ambiguous, so the phone mutes itself for the second window: whatever disappears
  // is the phone.  recA = phone audible, recB = phone muted; refA/refB = the known signal for each window (shorter than
  // the window, so the lag has room).  Returns the delay of the phone behind the reference.
  function dualOnce(recAin, recBin, refAin, refBin, fsIn, o) {
    o = Object.assign({ beta: 0.7, zMin: 7, searchLo: 0, searchHi: Infinity, phoneLoMs: -250, phoneHiMs: 900, alignedGamma: 1.35, minRatio: 0.4, minRatioAhead: 0.6 }, o || {});
    const f = Math.max(1, Math.floor(fsIn / 14000)), fs = fsIn / f;
    const recA = decimate(recAin, f), recB = decimate(recBin, f), refA = decimate(refAin, f), refB = decimate(refBin, f);
    const cA = xcorr(recA, refA, fs, { beta: o.beta }), cB = xcorr(recB, refB, fs, { beta: o.beta });
    if (!cA.length || !cB.length) return { ok: false, reasons: ["recording shorter than the reference"] };
    const sA = robustSigma(cA, 0, cA.length), sB = robustSigma(cB, 0, cB.length);
    const lead = Math.round(0.02 * fs), sep = Math.round(0.0008 * fs);
    const n = Math.min(cA.length, cB.length);
    const lo = o.searchLo / f, hi = Math.min(n - 2, o.searchHi / f);
    const pr = peakIn(cB, sB, lo, hi, Math.round(0.05 * fs), 0.5, sep);       // the reference alone (direct path may precede a stronger echo by up to 50 ms)
    if (!pr) return { ok: false, reasons: ["nothing found"] };
    const out = { ok: true, reasons: [], fs: fsIn, two: false, refZ: pr.z, refLag: pr.i * f };
    const at = Math.round(pr.i);
    const zA = cA[at] / sA, zB = cB[at] / sB;
    // How much louder the reference peak looks with the phone playing too.  The two windows hold different stretches of
    // the sound, so each peak is first divided by that stretch's own best-possible (self-correlation) height.
    const selfPeak = (r) => { const pad = new Float32Array(r.length + (r.length >> 1)); pad.set(r); const cc = xcorr(pad, r, fs, { beta: o.beta }); return Math.abs(cc[0]) || 1; };
    const nA = selfPeak(refA), nB = selfPeak(refB);
    const gamma = zB !== 0 ? (zA / nA * nB) / zB : 1;
    out.gamma = gamma;
    const d = new Float64Array(n);
    const gScale = zB !== 0 ? zA / zB : 1;                                  // cancel the reference peak itself (exactly zero at its lag)
    for (let i = 0; i < n; i++) d[i] = cA[i] / sA - gScale * cB[i] / sB;
    const dsig = robustSigma(d, 0, n);
    // The reference's own peak leaves a little residue right next to itself in d (the two windows hold different stretches of the
    // sound), so a "phone" within 12 ms of the radio is not believed from d (0.6.3: was 3 ms; with the phone absent the residue 4.5 ms away passed as a phone): the aligned test below (gamma) covers that case.
    const excl = Math.round(0.012 * fs), pLo = Math.max(lo, pr.i + o.phoneLoMs / 1000 * fs), pHi = Math.min(hi, pr.i + o.phoneHiMs / 1000 * fs);
    const phA = pr.i - excl > pLo ? peakIn(d, dsig, pLo, pr.i - excl, lead, 0.5, sep) : null, phB = pHi > pr.i + excl ? peakIn(d, dsig, pr.i + excl, pHi, lead, 0.5, sep) : null;
    const ph = phA && phB ? (phA.z > phB.z ? phA : phB) : (phA || phB);
    out.phoneZ = ph ? ph.z : 0;
    // The two windows hold different stretches of the sound, so the reference's own echoes do not cancel perfectly in d:
    // a real phone must stand clearly above that residue (at least minRatio of the reference's height in window A).
    const refAmp = Math.abs(zA), phAmp = ph ? Math.abs(d[ph.raw]) : 0;
    out.ratio = refAmp > 0 ? Math.min(1, phAmp / refAmp) : 0;
    if (ph && ph.z >= o.zMin && out.ratio >= (ph.i < pr.i - 0.012 * fs ? o.minRatioAhead : o.minRatio)) {   // a phone AHEAD of the radio is unusual: demand more
      out.two = true; out.phoneLag = ph.i * f; out.deltaSamples = (ph.i - pr.i) * f; out.deltaMs = (ph.i - pr.i) / fs * 1000;
    } else if (gamma >= o.alignedGamma && pr.z >= o.zMin) {                   // the phone adds to the reference peak itself
      out.two = true; out.aligned = true; out.deltaMs = 0; out.deltaSamples = 0; out.ratio = Math.min(1, gamma - 1);
      out.phoneZ = pr.z * Math.min(1, gamma - 1);
    }
    return out;
  }

  // Windows: recA/recB 5.0 s, refA/refB 3.0 s taken 0.5 s into each window (so the radio is expected ~0.5 s into the recording).
  // Besides the whole window, each half of the reference is evaluated on its own; a real phone shows up at the same
  // delay in all of them, echo residue and chance peaks do not.  All found answers must agree within `agreeMs`.
  function locateDualAB(recA, recB, refA, refB, fsIn, o) {
    o = Object.assign({ verify: true, agreeMs: 15, searchLo: 0, searchHi: Infinity }, o || {});   // 0.6.5: was 4 ms: real phones gave 77 / 72 ms and were thrown out; two captures must still agree within 20 ms
    const full = dualOnce(recA, recB, refA, refB, fsIn, o);
    if (!o.verify || !full.ok || !full.two) return full;
    const fs = fsIn, S = (x, a, b) => x.subarray(Math.round(a * fs), Math.min(x.length, Math.round(b * fs)));
    if (recA.length < 4.9 * fs || refA.length < 2.95 * fs) return full;      // other geometry: no verification
    const h1 = dualOnce(S(recA, 0, 3.4), S(recB, 0, 3.4), S(refA, 0, 1.5), S(refB, 0, 1.5), fs, Object.assign({}, o, { searchLo: o.searchLo, searchHi: o.searchHi }));
    const h2 = dualOnce(S(recA, 1.0, 5.0), S(recB, 1.0, 5.0), S(refA, 1.5, 3.0), S(refB, 1.5, 3.0), fs, Object.assign({}, o, { searchLo: o.searchLo + 1.0 * fs, searchHi: o.searchHi + 1.0 * fs }));
    const ds = [full.deltaMs]; let found = 0;
    [h1, h2].forEach((h) => { if (h.ok && h.two) { ds.push(h.deltaMs); found++; } });
    full.halves = [h1.two ? h1.deltaMs : null, h2.two ? h2.deltaMs : null];
    const spread = Math.max.apply(null, ds) - Math.min.apply(null, ds);
    full.verifySpreadMs = spread;
    if (found < 1 || spread > o.agreeMs) { full.two = false; full.inconsistent = true; full.reasons = ["the two halves of the recording disagreed (" + ds.map((x) => x.toFixed(0)).join(", ") + " ms)"]; }
    return full;
  }

  // ---- decisions -------------------------------------------------------------------------------------------
  // Own chirps.  rawMs = (arrival of the chirp in the recording) - (when the player claims it is audible).
  // 0.6.9: ONE set of limits for "what correction may Auto-sync accept" and "where do we look for the beeps", so the detector can never be
  // blind to a result the decision logic would accept (0.6.8 accepted residuals down to -600 ms but only searched 300 ms before the claim).
  // The decision works on d = raw - lInMs, where raw = (beeps heard) - (when the player believed them audible), so the earliest raw
  // that can still be accepted is minMs + lInMs; the latest is maxMs + lInMs.  marginMs covers detector uncertainty.
  const LIMITS = { minMs: -600, maxMs: 1200, marginMs: 50, floorLoMs: 300, hiMs: 2000 };
  // Search window, in ms relative to the claim, for a recording whose microphone delay is lInMs and whose accepted range is [minMs, maxMs].
  function searchWindowMs(lInMs, minMs, maxMs) {
    const L = LIMITS, lo = (minMs == null ? L.minMs : minMs) + (lInMs || 0) - L.marginMs, hi = (maxMs == null ? L.maxMs : maxMs) + (lInMs || 0) + L.marginMs;
    return { loMs: Math.min(lo, -L.floorLoMs), hiMs: Math.max(hi, L.hiMs) };   // never narrower than the 0.6.8 window (300 ms before, 2 s after)
  }
  // lInMs: our estimate of the microphone's own latency (unknown on a real phone, see docs).
  function decideOwn(m, o) {
    // lInSource: "measured" (this phone's microphone delay was measured, see AutoSync mode "mic"), "sim", "reported", "assumed".
    // btLikely: the player's own output latency claim or the device names say Bluetooth / car.
    o = Object.assign({ lInMs: 25, lInUncMs: 15, deadMs: 30, maxMs: LIMITS.maxMs, minMs: LIMITS.minMs, zMin: 8, lInSource: "measured", btLikely: true, bigMs: 150, implausibleMs: 250, claimMs: 0, btClaimMs: 130, allowBt: false, baselineOk: false }, o || {});
    const R = { level: "low", applied: false, offsetMs: null, uncMs: null, reasons: [], rawMs: m.rawMs, lInMs: o.lInMs, lInSource: o.lInSource };
    if (!m.ok) { R.reasons.push(m.reasons && m.reasons[0] || "no measurement"); return R; }
    const d = m.rawMs - o.lInMs;
    R.measuredMs = d;
    // How much do we believe it?
    let score = 0;
    if (m.trainZ >= 3 * o.zMin) score += 2; else if (m.trainZ >= o.zMin) score += 1; else R.reasons.push("the test sound was barely louder than the noise: turn the phone volume up or move the phone closer to the speaker");
    if (m.nBursts >= 7) score += 2; else if (m.nBursts >= 5) score += 1; else R.reasons.push("only " + m.nBursts + " of 8 beeps were heard: turn the volume up or go somewhere quieter");
    if (m.spreadMs != null) { if (m.spreadMs <= 1.5) score += 2; else if (m.spreadMs <= 4) score += 1; else R.reasons.push("the beeps landed unevenly (" + m.spreadMs.toFixed(1) + " ms): echo or noise"); }
    if (m.skewPpm != null && Math.abs(m.skewPpm) > 3000) { score -= 2; R.reasons.push("the recording had gaps"); }
    if (m.peak != null && m.peak > 0.97) { score -= 1; R.reasons.push("the microphone clipped: lower the volume a little"); }
    if (m.snrDb != null && m.snrDb < 6) { score -= 1; }
    if (d > o.maxMs || d < o.minMs) { score = 0; R.reasons.push("the measured delay (" + Math.round(d) + " ms) is outside what is plausible"); }
    // 0.6.2 (real-phone data, Android 10 + Bluetooth speaker: -180, then -115, both labelled high): on an output the phone itself says
    // is delayed by 130 ms or more, the beeps-through-the-microphone method is NOT trusted: it needs the microphone's delay, which cannot
    // be measured without assuming the phone speaker's output claim is right (it is not on every phone), and Bluetooth start-up
    // latency varies by tens of ms between runs.  An early (negative) answer there is impossible; any answer is only informational.
    // 0.6.5: on Bluetooth the beeps are only used DIFFERENTIALLY: (this reading) minus (the same phone's own speaker, measured once
    // with Bluetooth OFF and saved).  The microphone's delay cancels out.  Without that saved phone baseline nothing is applied.
    if (score > 0 && o.claimMs >= o.btClaimMs && o.lInSource !== "sim" && !o.allowBt) {
      // 0.6.8: no "Bluetooth is never early" rule.  This is the error LEFT after the player's compensation, so it is negative whenever the
      // player over-compensates (it applies 300 ms for a speaker that is really 135 ms).  Only detector quality can reject a reading.
      if (d < -30) R.reasons.push("the sound is " + Math.round(-d) + " ms EARLY: the phone compensates more than this output needs");
      if (!o.baselineOk) { score = 0; R.needBaseline = true; R.reasons.unshift("on a Bluetooth or car output the beeps need this phone's own speaker measured first (turn Bluetooth off for 5 seconds and tap \u201cMeasure this phone\u201d, then reconnect). Nothing was changed. Or tune it by ear with the + and \u2212 buttons"); }
      else { R.btDifferential = true; R.estimated = true; R.reasons.push("Beta: Bluetooth reading relative to this phone's own speaker, check it by ear"); if (score > 4) score = 4; }
    }
    // The microphone's own delay is the one thing the chirp cannot see.  On Android it can be 100-300 ms by itself, so a big
    // answer from a phone whose microphone delay was never measured is more likely the microphone than the speaker: hold it back.
    if (score > 0 && Math.abs(d) > o.bigMs && (o.lInSource === "assumed" || o.lInSource === "reported")) {
      score = 0; R.needMicCal = true;
      R.reasons.unshift("the beeps arrived " + Math.round(m.rawMs) + " ms late, but this phone's microphone delay has not been measured, and the microphone alone can add 100-300 ms on Android. Nothing was changed: do the one-time microphone measurement below first");
    } else if (score > 0 && d > o.implausibleMs && !o.btLikely) {
      score = 0; R.implausible = true;
      R.reasons.unshift("the delay (" + Math.round(d) + " ms) is bigger than a phone speaker can have, and no Bluetooth or car output was detected. Nothing was changed");
    }
    R.score = score;
    R.level = score >= 5 ? "high" : score >= 3 ? "ok" : "low";
    R.uncMs = Math.round(Math.hypot(o.lInUncMs, m.spreadMs || 0, 1.5));
    if (R.level !== "low") {
      // inside the dead zone the measurement cannot tell "perfect" from "mic latency guess is wrong": keep 0
      if (Math.abs(d) <= o.deadMs) { R.offsetMs = 0; R.applied = true; R.noCorrection = true; }
      else { R.offsetMs = Math.round(d / 5) * 5; R.applied = true; }
    }
    return R;
  }
  // Radio / speakers (two sources).  deltaMs = phone minus reference, as heard in one recording; currentOffsetMs is
  // what the engine was applying while the phone played.
  function decideDual(m, currentOffsetMs, o) {
    o = Object.assign({ deadMs: 8, maxMs: 800, minMs: -250 }, o || {});
    const R = { level: "low", applied: false, offsetMs: null, uncMs: null, reasons: [] };
    if (!m.ok) { R.reasons.push(m.reasons && m.reasons[0] || "no measurement"); return R; }
    if (!m.two) {
      let why;
      if (m.inconsistent) why = m.reasons[0] + ": noise or movement, try again";
      else if (m.refZ < 7) why = "the radio / show speakers were not heard (is the volume up and the mic uncovered?)";
      else if (m.phoneZ != null && m.refZ > 0 && m.phoneZ < 0.35 * m.refZ) why = "the phone's sound was much fainter than the radio at the microphone: turn the Bluetooth speaker / phone volume up (or the radio down) and hold the phone closer to the speaker";
      else why = "the phone's own sound was not heard separately from the radio: raise the phone / speaker volume so both are about equally loud";
      R.reasons.push(why); return R;
    }
    const d = m.deltaMs;
    R.measuredMs = d;
    let score = 0;
    if (m.refZ >= 15 && m.phoneZ >= 15) score += 2; else if (m.refZ >= 8 && m.phoneZ >= 8) score += 1; else R.reasons.push("one of the two sounds was faint (raise the speaker volume or lower the radio so they are about equal)");
    if (m.aligned) score += 1; else if (m.ratio >= 0.4) score += 1;
    if (d > o.minMs) score += 1; else R.reasons.push("the phone seems far ahead of the radio/speakers");
    if (d > o.maxMs || d < o.minMs) { score = 0; R.reasons.push("the delay between the two (" + Math.round(d) + " ms) is outside what is plausible"); }
    R.score = score;
    R.level = score >= 4 ? "high" : score >= 3 ? "ok" : "low";
    R.uncMs = 3;
    if (R.level !== "low") {
      R.offsetMs = Math.round(((currentOffsetMs || 0) + d) / 5) * 5;
      R.applied = true;
      if (Math.abs(d) <= o.deadMs) R.noCorrection = true;
    }
    return R;
  }

  // ---- which microphone ----------------------------------------------------------------------------------
  // Opening a Bluetooth headset/car microphone switches the link to the phone-call profile (HFP): mono, low
  // quality and a different delay than the music link we want to measure.  Prefer the built-in microphone.
  const BT_RE = /(bluetooth|hands-?free|hfp|sco|airpods|buds|headset|headphone|car\b|handsfree|bt\b|earbud|wh-|wf-)/i;
  const BUILTIN_RE = /(built-?in|internal|phone|microphone array|mic1|primary|front|bottom|default - (?!bluetooth))/i;
  function pickMic(devices) {
    const ins = (devices || []).filter((d) => d.kind === "audioinput");
    if (!ins.length) return { deviceId: null, reason: "no input device listed" };
    const labelled = ins.filter((d) => d.label);
    if (!labelled.length) return { deviceId: null, reason: "labels hidden" };
    const good = labelled.filter((d) => !BT_RE.test(d.label));
    const builtin = good.find((d) => BUILTIN_RE.test(d.label)) || good[0];
    if (builtin) return { deviceId: builtin.deviceId, label: builtin.label, reason: "preferred a non-Bluetooth microphone", btPresent: labelled.length > good.length };
    return { deviceId: null, label: labelled[0].label, reason: "only Bluetooth microphones listed", btOnly: true };
  }

  const api = { fft, nextPow2, DEFAULTS, makeChirp, makeTrain, makeMarker, xcorr, robustSigma, peakIn, locateTrain, locateDualAB, decimate,
                decideOwn, decideDual, pickMic, peakLevel, estimateSnr, LIMITS, searchWindowMs, SIGNALS, makeSignal, makeCodedNoise, recStats, spectrogram, decideCapture, decideDirect, pickCapturePair, CAP_LIMITS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.XLCal = api;
})(typeof self !== "undefined" ? self : this);
