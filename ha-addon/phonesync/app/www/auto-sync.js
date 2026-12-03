/*
 * auto-sync.js - one-tap timing calibration for the phone player (0.6.0).  See docs/20-chirp-calibration.md.
 *
 *   own mode     the phone plays 8 chirps through the SAME output path as the show (Web Audio graph or <audio>
 *                element), records them with the microphone and compares when they arrived with when the
 *                player claimed they would be audible.  The difference is what the player does not know about
 *                (Bluetooth, car head unit, speaker DSP).
 *   listen mode  the phone plays the show normally, the microphone hears the FM radio / show speakers AND the
 *                phone; the phone mutes itself for the second half so the two can be told apart; the delay of the
 *                phone behind the radio is measured against the known sound (marker file or the show music).
 *
 * Needs a secure context (https:// or localhost) for the microphone.  Everything is processed in the page; nothing is
 * uploaded.  Test-only hook: opts.simRoom replaces microphone + speaker with a simulated acoustic path.
 */
(function (root) {
  "use strict";
  const XL = root.XLCal || (typeof require !== "undefined" ? require("./calibrate.js") : null);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const perfNow = () => (root.performance ? root.performance.now() : Date.now());

  function wavUrl(samples, fs) {
    const n = samples.length, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, fs, true); v.setUint32(28, fs * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
    return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
  }
  function fitLine(xs, ys) {
    const n = xs.length; if (n < 3) return null;
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
    if (sxx <= 0) return null;
    const a = sxy / sxx; return { a, b: my - a * mx };
  }
  // robust line: fit, drop the worst 15 %, fit again
  function fitRobust(xs, ys) {
    let L = fitLine(xs, ys); if (!L) return null;
    const res = xs.map((x, i) => Math.abs(ys[i] - (L.a * x + L.b))), thr = res.slice().sort((a, b) => a - b)[Math.floor(res.length * 0.85)];
    const X = [], Y = []; xs.forEach((x, i) => { if (res[i] <= thr) { X.push(x); Y.push(ys[i]); } });
    return fitLine(X, Y) || L;
  }

  const WORKLET_SRC = "class XlRec extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0;this.t=0;}" +
    "process(i){const x=i[0]&&i[0][0];if(x){if(this.n===0)this.t=currentTime;this.b.set(x,this.n);this.n+=x.length;" +
    "if(this.n>=2048){const o=this.b.slice(0,this.n);this.port.postMessage({t:this.t,d:o},[o.buffer]);this.n=0;}}return true;}}" +
    "registerProcessor('xl-rec',XlRec);";

  // Records `stream` in `ctx`; every chunk is stamped with the context time of its first sample.
  async function startRecorder(ctx, stream, node) {
    const src = node || ctx.createMediaStreamSource(stream), sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
    const rec = { fs: ctx.sampleRate, chunks: [], kind: null, node: null, src, sink, stop() { try { rec.node && rec.node.disconnect(); src.disconnect(); sink.disconnect(); } catch (e) {} } };
    const push = (t, d) => rec.chunks.push({ t, d });
    let ok = false;
    if (ctx.audioWorklet && ctx.audioWorklet.addModule && typeof AudioWorkletNode !== "undefined") {
      try {
        const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));
        await ctx.audioWorklet.addModule(url);
        const node = new AudioWorkletNode(ctx, "xl-rec", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
        node.port.onmessage = (e) => push(e.data.t, e.data.d);
        src.connect(node); node.connect(sink); rec.node = node; rec.kind = "worklet"; ok = true;
      } catch (e) { rec.workletError = String(e); }
    }
    if (!ok) {
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = (e) => { push(e.playbackTime != null ? e.playbackTime : ctx.currentTime, new Float32Array(e.inputBuffer.getChannelData(0))); };
      src.connect(sp); sp.connect(sink); rec.node = sp; rec.kind = "scriptprocessor";
    }
    return rec;
  }
  // Chunks -> one Float32Array on a continuous time base (dropped blocks become silence); t0 = context time of sample 0
  function assemble(rec) {
    const ch = rec.chunks.slice().sort((a, b) => a.t - b.t);
    if (!ch.length) return { samples: new Float32Array(0), t0: 0, fs: rec.fs, gaps: 0 };
    const t0 = ch[0].t, fs = rec.fs; let total = 0, gaps = 0, maxGapMs = 0;
    const plan = [];
    let cur = 0;
    for (const c of ch) {
      const idx = Math.round((c.t - t0) * fs);
      if (idx > cur + 4) { gaps++; maxGapMs = Math.max(maxGapMs, (idx - cur) / fs * 1000); }
      if (idx + c.d.length <= cur) continue;
      plan.push({ idx: Math.max(idx, cur), c }); cur = Math.max(idx, cur) + c.d.length - Math.max(0, cur - idx);
    }
    total = cur;
    const out = new Float32Array(total);
    for (const p of plan) { const skip = Math.max(0, cur === 0 ? 0 : 0); out.set(p.c.d, p.idx); }
    return { samples: out, t0, fs, gaps, maxGapMs };
  }

  class AutoSync {
    // deps: { AC, actx (the Web Audio player's context or null), wap (WebAudioPlayer or null), el (the show <audio> element),
    //         client (PhoneSyncClient), platform, getOffsetMs(), setOffsetMs(ms), audioBase, onProgress(text, frac), simRoom }
    constructor(deps) { this.d = deps; this.aborted = false; this.busy = false; }

    static secure() { return !!(root.isSecureContext && root.navigator && navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }
    abort() { this.aborted = true; }
    _say(text, frac) { if (this.d.onProgress) try { this.d.onProgress(text, frac); } catch (e) {} }
    _check() { if (this.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true }); }

    // ---- microphone ---------------------------------------------------------------------------------------------
    async _openMic() {
      if (this.d.simRoom) return { stream: null, note: "simulated room", settings: {} };
      const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
      let stream = await navigator.mediaDevices.getUserMedia({ audio: base });
      let note = "", pick = null;
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        pick = XL.pickMic(devs);
        const cur = stream.getAudioTracks()[0], curId = cur && cur.getSettings && cur.getSettings().deviceId;
        if (pick.deviceId && pick.deviceId !== curId && curId !== undefined) {
          const s2 = await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ deviceId: { exact: pick.deviceId } }, base) });
          stream.getTracks().forEach((t) => t.stop()); stream = s2; note = "using the phone's own microphone";
        } else if (pick.btOnly) note = "only a Bluetooth microphone is available: the car/headset may switch to call quality during the test";
      } catch (e) { note = "could not choose a microphone: " + e; }
      const tr = stream.getAudioTracks()[0], settings = tr && tr.getSettings ? tr.getSettings() : {};
      return { stream, note, settings, label: (tr && tr.label) || "", pick };
    }
    _micLatencyMs(settings, ctx) {
      // Chrome reports an input latency in the track settings on some platforms; otherwise a typical value for the platform.
      if (settings && typeof settings.latency === "number" && settings.latency > 0 && settings.latency < 0.2) return settings.latency * 1000 + (ctx && ctx.baseLatency ? ctx.baseLatency * 1000 : 0);
      return { android: 25, ios: 20, desktop: 20 }[this.d.platform] || 25;
    }

    // ---- contexts and show muting ---------------------------------------------------------------------------------
    // Called synchronously inside the tap so the browser lets us play sound later.
    prepare() {
      const d = this.d; this._ce = null;
      const AC = d.AC || root.AudioContext || root.webkitAudioContext;
      this._ownCtx = !d.actx;
      this.ctx = d.actx || new AC();
      try { this.ctx.resume(); } catch (e) {}
      if (!d.wap) {   // element engine: a second element for the beeps, unlocked now
        const ce = new Audio(); ce.setAttribute("playsinline", ""); ce.preload = "auto";
        ce.src = wavUrl(new Float32Array(2205), 44100); ce.play().catch(() => {});
        this._ce = ce;
      }
    }
    _mute(on) {
      const d = this.d;
      try { if (d.wap) d.wap.setMuted(on); else if (d.el) d.el.muted = on; } catch (e) {}
    }
    _outLatencySec() {   // what the player itself believes (same source as WebAudioPlayer.audibleCtxTime)
      const c = this.ctx; let lat = null;
      if (typeof c.getOutputTimestamp === "function") {
        const ts = c.getOutputTimestamp();
        if (ts && ts.contextTime > 0 && ts.performanceTime > 0) { lat = c.currentTime - (ts.contextTime + (perfNow() - ts.performanceTime) / 1000); if (!(lat > -0.05 && lat < 1.5)) lat = null; }
      }
      if (lat === null) lat = (c.outputLatency || 0) + (c.baseLatency || 0);
      const w = this.d.wap;
      if (w && w._out && w._out === w._dest) lat += w.streamExtraSec || 0;
      return lat;
    }

    // ---- the public entry --------------------------------------------------------------------------------------------
    // mode "own" | "listen".  Resolves with a result object (never rejects except for programming errors).
    async run(mode) {
      if (this.busy) return { ok: false, error: "busy" };
      this.busy = true; this.aborted = false;
      const R = { ok: false, mode, level: "low", applied: false, offsetMs: null, reasons: [], attempts: [] };
      let mic = null, recorder = null, cap = null;
      try {
        if (!AutoSync.secure() && !this.d.simRoom) { R.error = "insecure"; R.reasons.push("the microphone needs the secure (https) address"); return R; }
        if (!this.ctx) this.prepare();
        this._say("Allow the microphone when your phone asks", 0.05);
        mic = await this._openMic(); this._check();
        R.micNote = mic.note || ""; R.micLabel = mic.label || ""; R.echoCancellation = mic.settings && mic.settings.echoCancellation;
        cap = this.ctx;
        if (cap.state !== "running") { try { await cap.resume(); } catch (e) {} }
        const nTry = mode === "own" ? 2 : 1;
        const results = [];
        for (let k = 0; k < nTry; k++) {
          this._check();
          const one = mode === "own" ? await this._runOwn(mic, k) : await this._runListen(mic);
          R.attempts.push(one); results.push(one);
          if (one.level === "high" || one.error) break;
          if (k + 1 < nTry) { this._say("Not sure yet - trying once more", 0.5); await sleep(900); }
        }
        // combine attempts
        const good = results.filter((r) => r.level !== "low" && r.offsetMs != null);
        let best = results.slice().sort((a, b) => (b.score || 0) - (a.score || 0))[0];
        if (good.length >= 2) {
          const a = good[0], b = good[1];
          const am = a.measuredMs != null ? a.measuredMs : 0, bm = b.measuredMs != null ? b.measuredMs : 0;
          if (a.noCorrection && b.noCorrection) {
            best = Object.assign({}, a, { offsetMs: 0, level: "high", agreed: true, noCorrection: true, measuredMs: (am + bm) / 2 });
          } else if (Math.abs(am - bm) <= 30) {      // the two tries differ by what the output clock and the microphone can explain: use the mean, 'ok' unless they are close
            const avg = (a.offsetMs + b.offsetMs) / 2, close = Math.abs(am - bm) <= 12;
            best = Object.assign({}, a, { offsetMs: Math.round(avg / 5) * 5, level: close ? "high" : "ok", agreed: close, noCorrection: false });
            if (!close) best.reasons = (best.reasons || []).concat(["the two tries differed by " + Math.round(Math.abs(am - bm)) + " ms"]);
          } else { best = Object.assign({}, a, { level: "low", offsetMs: null, applied: false, reasons: ["two tries gave different answers (" + Math.round(a.measuredMs) + " and " + Math.round(b.measuredMs) + " ms): noise or movement"] }); }
        }
        Object.assign(R, best);
        R.ok = R.level !== "low" && R.offsetMs != null;
        R.attempts = results.length; R.first = { recPeak: results[0].recPeak, recSec: results[0].recSec, claimMsInRec: results[0].claimMsInRec };
        if (R.ok) {
          R.previousOffsetMs = this.d.getOffsetMs();
          this.d.setOffsetMs(R.offsetMs);
        }
        this._say("", 1);
      } catch (e) {
        R.error = e && e.cancelled ? "cancelled" : String(e && e.name ? e.name + ": " + e.message : e);
        if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) { R.error = "mic-denied"; R.reasons.push("the microphone is blocked: allow it for this site, then try again"); }
        else if (e && e.name === "NotFoundError") { R.error = "no-mic"; R.reasons.push("no microphone found"); }
      } finally {
        this._mute(false);
        try { if (recorder) recorder.stop(); } catch (e) {}
        try { if (mic && mic.stream) mic.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
        if (this._ce) { try { this._ce.pause(); } catch (e) {} this._ce = null; }
        if (this._ownCtx && this.ctx) { try { this.ctx.close(); } catch (e) {} this.ctx = null; this._ownCtx = false; }
        this.busy = false;
      }
      return R;
    }

    // ---- own chirps -----------------------------------------------------------------------------------------------------
    async _runOwn(mic, attempt) {
      const d = this.d, ctx = this.ctx, fs = ctx.sampleRate, train = XL.makeTrain(fs);
      const A = { mode: "own", attempt };
      let rec = null, stream = mic.stream, simTap = null, ce = null;
      const maps = { ctx: [], perf: [], el: [], elPerf: [] };
      this._mute(true);
      // simulated acoustic path (tests): speaker -> delay -> noise -> microphone
      if (d.simRoom) { simTap = this._simMicStream(ctx, d.simRoom); stream = simTap.stream; }
      rec = await startRecorder(ctx, stream, simTap && simTap.out);
      try {
        this._say("Hold the phone near the speaker you listen on. Beeps are playing...", 0.15);
        await sleep(350); this._check();
        let claimArrival, claimNote;
        const sampler = setInterval(() => { maps.ctx.push(ctx.currentTime); maps.perf.push(perfNow()); if (ce) { maps.el.push(ce.currentTime); maps.elPerf.push(perfNow()); } }, 20);
        const lats = [];
        let startedCtx = null;
        if (d.wap) {
          const src = ctx.createBufferSource(), buf = ctx.createBuffer(1, train.samples.length, fs); buf.getChannelData(0).set(train.samples);
          src.buffer = buf; const g = ctx.createGain(); g.gain.value = 1; src.connect(g);
          g.connect(d.wap.outputNode()); if (simTap) simTap.attach(g);
          startedCtx = ctx.currentTime + 0.35; src.start(startedCtx); A.engine = "webaudio";
          const latT = setInterval(() => lats.push(this._outLatencySec()), 100);
          await sleep(Math.round((train.durationSec + 0.35 + 1.4) * 1000));
          clearInterval(latT);
          lats.sort((a, b) => a - b); A.outLatMs = lats.length ? lats[lats.length >> 1] * 1000 : 0;
          claimArrival = startedCtx + (lats.length ? lats[lats.length >> 1] : 0);
          claimNote = "web audio output latency " + A.outLatMs.toFixed(0) + " ms";
        } else {
          ce = this._ce || new Audio(); this._ce = ce;
          const url = wavUrl(train.samples, fs); ce.src = url; ce.loop = false;
          await ce.play().catch((e) => { throw new Error("could not play the test sound: " + e); });
          if (simTap) await simTap.attachElement(ce);
          A.engine = "element";
          await sleep(Math.round((train.durationSec + 1.6) * 1000));
          try { ce.pause(); } catch (e) {} URL.revokeObjectURL(url);
          // when did the element say position 0 was audible?  (the same clock the show player trusts: currentTime)
          const xs = [], ys = []; for (let i = 0; i < maps.el.length; i++) if (maps.el[i] > 0.05 && maps.el[i] < train.durationSec - 0.05 && (i === 0 || maps.el[i] !== maps.el[i - 1])) { xs.push(maps.elPerf[i]); ys.push(maps.el[i]); }
          const L = fitRobust(xs, ys); if (!L || Math.abs(L.a * 1000 - 1) > 0.03) throw new Error("the beep player did not run steadily");
          const perf0 = (0 - L.b) / L.a;
          const C = fitRobust(maps.perf, maps.ctx);   // ctx time as a function of perf time
          if (!C) throw new Error("no audio clock");
          claimArrival = C.a * perf0 + C.b; A.outLatMs = 0; claimNote = "element currentTime";
        }
        clearInterval(sampler);
        this._say("Working out the delay...", 0.8);
        await sleep(30);
        const a = assemble(rec); A.recSec = a.samples.length / fs; A.gaps = a.gaps; A.maxGapMs = a.maxGapMs;
        const claimIdx = (claimArrival - a.t0) * fs;
        A.recPeak = XL.peakLevel ? XL.peakLevel(a.samples) : null; A.claimMsInRec = claimIdx / fs * 1000;
        if (root.__xlDumpRec) root.__xlDumpRec = { fs, samples: Array.from(a.samples.slice(0, Math.min(a.samples.length, fs * 14))), claimIdx };
        const m = XL.locateTrain(a.samples, fs, train, { searchLo: Math.max(0, claimIdx - 0.3 * fs), searchHi: claimIdx + 1.2 * fs });
        A.measure = { nBursts: m.nBursts, trainZ: m.trainZ, spreadMs: m.spreadMs, snrDb: m.snrDb, skewPpm: m.skewPpm, peak: m.peak };
        if (!m.ok) { A.level = "low"; A.reasons = m.reasons.length ? m.reasons : ["could not find the beeps"]; return A; }
        const raw = (a.t0 + m.lagSamples / fs - claimArrival) * 1000;
        const lIn = this._micLatencyMs(mic.settings, ctx);
        const dec = XL.decideOwn(Object.assign({ rawMs: raw }, m), { lInMs: lIn });
        if (a.gaps > 0 && a.maxGapMs > 20) { dec.reasons.push("the recording had a gap (" + a.maxGapMs.toFixed(0) + " ms)"); if (dec.level === "high") dec.level = "ok"; }
        if (mic.settings && mic.settings.echoCancellation === true) { dec.reasons.push("this phone keeps echo cancellation on, which can hide its own beeps"); }
        Object.assign(A, dec, { rawMs: raw, claim: claimNote, lInMs: lIn });
        return A;
      } finally { try { rec.stop(); } catch (e) {} this._mute(false); if (simTap) simTap.close(); }
    }

    // ---- listen to the radio / show speakers ----------------------------------------------------------------------------------
    async _runListen(mic) {
      const d = this.d, ctx = this.ctx, fs = ctx.sampleRate, cl = d.client;
      const A = { mode: "listen" };
      const st = cl && cl.state;
      if (!st || !st.playing || !st.file || cl.showPosition() === null) { A.level = "low"; A.error = "no-show"; A.reasons = ["the show is not playing right now: start listening and wait until the page says it is in sync, then try again"]; return A; }
      const file = st.file;
      this._say("Getting the show audio ready...", 0.08);
      const refAudio = await this._decodeShowFile(file, ctx);
      this._check();
      const maps = { ctx: [], perf: [] };
      let stream = mic.stream, simTap = null;
      if (d.simRoom) { simTap = this._simMicStream(ctx, d.simRoom, { listen: true }); stream = simTap.stream; }
      const rec = await startRecorder(ctx, stream, simTap && simTap.out);
      try {
        const sampler = setInterval(() => { maps.ctx.push(ctx.currentTime); maps.perf.push(perfNow()); }, 20);
        if (simTap && d.simRoom.radio) {     // test hook: an FM radio / show speaker playing the show at show time + delay
          await sleep(500);
          const Cm = fitRobust(maps.perf, maps.ctx), tc = ctx.currentTime + 0.25;
          const pos = cl.showPositionAtPerf((tc - Cm.b) / Cm.a) - (d.simRoom.radio.delayMs || 0) / 1000;
          const b = ctx.createBuffer(1, refAudio.samples.length, refAudio.fs); b.getChannelData(0).set(refAudio.samples);
          const rs = ctx.createBufferSource(); rs.buffer = b; const rg = ctx.createGain(); rg.gain.value = d.simRoom.radio.gain == null ? 0.5 : d.simRoom.radio.gain;
          rs.connect(rg); rg.connect(simTap.out); rs.start(tc, Math.max(0, pos)); simTap.radioSrc = rs;
        }
        const T = 11.6;
        this._say("Keep the phone between the radio and the phone's own speaker. Listening...", 0.2);
        const tStart = perfNow(), onMute = 5.6 * 1000, offMute = (T - 0.2) * 1000;
        await sleep(onMute); this._check();
        this._mute(true); this._say("Listening to the radio only...", 0.55);
        await sleep(offMute - onMute); this._mute(false);
        await sleep(300); clearInterval(sampler);
        this._say("Working out the delay...", 0.85);
        const a = assemble(rec); A.recSec = a.samples.length / fs; A.gaps = a.gaps;
        const C = fitRobust(maps.perf, maps.ctx); if (!C) throw new Error("no audio clock");
        const showPosAtCtx = (tc) => cl.showPositionAtPerf((tc - C.b) / C.a);
        const slice = (arr, t0, t1) => arr.subarray(Math.max(0, Math.round(t0 * fs)), Math.min(arr.length, Math.round(t1 * fs)));
        const win = (rs, re, refOff, refLen) => {   // recording [rs, re) seconds; reference = file [pos(rs)+refOff, +refLen)
          const p = showPosAtCtx(a.t0 + rs); if (p === null || !isFinite(p)) return null;
          const r0 = Math.round((p + refOff) * refAudio.fs); if (r0 < 0 || r0 + refLen * refAudio.fs > refAudio.samples.length) return null;
          return { rec: slice(a.samples, rs, re), ref: refAudio.samples.subarray(r0, r0 + Math.round(refLen * refAudio.fs)) };
        };
        const wA = win(0.2, 5.2, 0.5, 3.0), wB = win(6.5, 11.5, 0.5, 3.0);
        if (!wA || !wB) { A.level = "low"; A.reasons = ["the show song is too short or just ended: try again while a longer song is playing"]; return A; }
        if (root.__xlDump) root.__xlDump = { fs, refFs: refAudio.fs, recA: Array.from(wA.rec), recB: Array.from(wB.rec), refA: Array.from(wA.ref), refB: Array.from(wB.ref) };   // test/debug hook
        const m = XL.locateDualAB(wA.rec, wB.rec, wA.ref, wB.ref, fs, { searchLo: 0.15 * fs, searchHi: 1.6 * fs });
        A.measure = { refZ: m.refZ, phoneZ: m.phoneZ, ratio: m.ratio, gamma: m.gamma, two: m.two };
        const dec = XL.decideDual(m, d.getOffsetMs());
        if (/xlisten-marker/i.test(file)) A.reference = "marker"; else { A.reference = "music"; if (dec.level === "high") dec.level = "ok"; }
        Object.assign(A, dec, { deltaMs: m.deltaMs });
        return A;
      } finally { try { rec.stop(); } catch (e) {} this._mute(false); if (simTap) simTap.close(); }
    }
    async _decodeShowFile(file, ctx) {
      const url = (this.d.audioBase || "/audio/") + file.split("/").map(encodeURIComponent).join("/");
      const r = await fetch(url, { cache: "force-cache" }); const ab = await r.arrayBuffer();
      const buf = await new Promise((res, rej) => { const p = ctx.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
      const n = buf.length, out = new Float32Array(n), chs = buf.numberOfChannels;
      for (let c = 0; c < chs; c++) { const ch = buf.getChannelData(c); for (let i = 0; i < n; i++) out[i] += ch[i] / chs; }
      return { samples: out, fs: buf.sampleRate };
    }

    // ---- test hook: a simulated acoustic path -------------------------------------------------------------------------------
    // simRoom: { extraDelayMs (what the player does NOT know about), claimMs (the output latency the player believes: we
    // add it so the simulated speaker is consistent), micLatencyMs, noise (0..1 amplitude), gain, radio: {delayMs, gain} }
    _simMicStream(ctx, room, o) {
      const out = ctx.createGain(), mix = ctx.createGain(); mix.gain.value = room.gain == null ? 0.5 : room.gain;
      const delay = ctx.createDelay(3); delay.delayTime.value = Math.max(0, ((room.claimMs != null ? room.claimMs : (this._outLatencySec() * 1000)) + (room.extraDelayMs || 0)) / 1000);
      mix.connect(delay); delay.connect(out);
      let noiseSrc = null;
      if (room.noise) {
        const n = ctx.sampleRate * 2, b = ctx.createBuffer(1, n, ctx.sampleRate), ch = b.getChannelData(0); for (let i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * room.noise;
        noiseSrc = ctx.createBufferSource(); noiseSrc.buffer = b; noiseSrc.loop = true; noiseSrc.connect(out); noiseSrc.start();
      }
      const self = { stream: null, out, attach: (node) => node.connect(mix),
        attachElement: async (el) => { const s = el.captureStream ? el.captureStream() : null; if (!s) return; for (let i = 0; i < 40 && !s.getAudioTracks().length; i++) await sleep(25); if (s.getAudioTracks().length) { const n = ctx.createMediaStreamSource(s); n.connect(mix); self._n = n; } },
        close: () => { try { noiseSrc && noiseSrc.stop(); } catch (e) {} try { self.radioSrc && self.radioSrc.stop(); } catch (e) {} } };
      if (o && o.listen) {
        // the player's own output is copied into the room: Web Audio via wap.tapNode, the element via captureStream
        if (this.d.wap) this.d.wap.tapNode = mix; else if (this.d.el && this.d.el.captureStream) { const s = this.d.el.captureStream(); const n = ctx.createMediaStreamSource(s); n.connect(mix); self._n = n; }
      }
      return self;
    }
  }

  const api = { AutoSync, wavUrl, assemble, startRecorder, fitLine, fitRobust };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.XLAutoSync = api;
})(typeof self !== "undefined" ? self : this);
