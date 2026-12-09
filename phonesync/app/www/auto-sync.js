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

  // ---- 0.6.10: opening the microphone, "normal" or "strict" ---------------------------------------------------------------------------------
  // normal: echoCancellation / noiseSuppression / autoGainControl asked as plain false (the browser may silently pick something else).
  // strict: {exact: false} for all three: the browser must meet them or refuse with OverconstrainedError.  A refusal is reported (which constraint)
  // and the call then falls back to the plain request, so the caller can show both what was refused and what was actually granted.
  // AudioSession is optional. WebKit can retain its voice-call category after the mic closes.
  // Never request play-and-record explicitly on Android; allow its own capture routing policy.
  function setAudioSession(type, nav) {
    try { const n = nav || root.navigator; if (n && n.audioSession) { n.audioSession.type = type; return true; } } catch (_) {}
    return false;
  }
  function prepareCaptureSession(nav) {
    const n = nav || root.navigator;
    if (!n) return false;
    const ua = n.userAgent || "";
    return (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && n.maxTouchPoints > 1)) && setAudioSession("play-and-record", n);
  }
  function stopMicStream(stream) {
    try { if (stream) for (const track of stream.getTracks()) { try { track.stop(); } catch (_) {} } } catch (_) {}
  }
  const MIC_BASE = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, latency: { ideal: 0 } };
  async function getMic(extra, strict) {
    const gum = (a) => navigator.mediaDevices.getUserMedia({ audio: a });
    const info = { strict: !!strict, ok: null, error: null };
    if (strict) {
      const ex = { echoCancellation: { exact: false }, noiseSuppression: { exact: false }, autoGainControl: { exact: false }, channelCount: 1, latency: { ideal: 0 } };
      try { const stream = await gum(Object.assign({}, ex, extra || {})); info.ok = true; return { stream, info }; }
      catch (e) {
        if (e && (e.name === "OverconstrainedError" || e.name === "ConstraintNotSatisfiedError")) { info.ok = false; info.error = { name: e.name, constraint: e.constraint || "", message: String(e.message || "") }; }
        else throw e;
      }
    }
    const stream = await gum(Object.assign({}, MIC_BASE, extra || {}));
    return { stream, info };
  }
  // Safari: exact built-in input when exposed; auto-first permission probe otherwise.
  function isAppleBuiltInMic(label) { return /iphone|ipad|ipod|built[ -]?in|internal microphone/i.test(label||""); }
  async function openSafariBuiltInMic(nav, extra, labSession = "play-and-record") {
    const md=nav.mediaDevices, history=[]; let stream=null;
    const enumerate=async()=>{try{return (await md.enumerateDevices()).filter(d=>d.kind==="audioinput");}catch(_){return [];}};
    const describe=t=>{const s=t.getSettings();return {label:t.label||"",sampleRate:s.sampleRate,echoCancellation:s.echoCancellation};};
    const open=async id=>{setAudioSession("auto",nav);const audio=Object.assign({},MIC_BASE,extra||{},id?{deviceId:{exact:id}}:{});stream=await md.getUserMedia({audio});setAudioSession(labSession,nav);const t=stream.getAudioTracks()[0];if(!t)throw Error("No microphone track");history.push({request:id?"exact built-in":"default under auto",...describe(t)});return t;};
    try {
      let devices=await enumerate(), target=devices.find(d=>d.deviceId&&isAppleBuiltInMic(d.label));
      let track=await open(target&&target.deviceId);devices=await enumerate();
      const verified=()=>{const s=track.getSettings();return isAppleBuiltInMic(track.label)||devices.some(d=>d.deviceId&&d.deviceId===s.deviceId&&isAppleBuiltInMic(d.label));};
      if(!verified()){target=devices.find(d=>d.deviceId&&isAppleBuiltInMic(d.label));if(target){stopMicStream(stream);stream=null;track=await open(target.deviceId);devices=await enumerate();}}
      if(!verified())throw Error("Safari did not grant the built-in microphone ("+(track.label||"unnamed input")+"). No calibration applied.");
      return {stream,track,history,inputs:devices.map(d=>d.label||"unnamed"),verified:true};
    }catch(e){stopMicStream(stream);setAudioSession("playback",nav);throw e;}
  }
  // One line for the logs: what was asked, what the browser refused, what it granted.
  function micReport(info, settings) {
    const g = settings || {}, set = (k) => (g[k] === undefined ? "?" : String(g[k]));
    return (info && info.strict ? "strict {exact:false}: " + (info.ok ? "accepted" : "REFUSED (" + (info.error ? info.error.name + (info.error.constraint ? " on " + info.error.constraint : "") : "?") + "), fell back to the plain request") : "plain request (false)") +
      "; granted echoCancellation " + set("echoCancellation") + ", noiseSuppression " + set("noiseSuppression") + ", autoGainControl " + set("autoGainControl");
  }

  const WORKLET_SRC = "class XlRec extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0;this.t=0;}" +
    "process(i){const x=i[0]&&i[0][0];if(x){if(this.n===0)this.t=currentTime;this.b.set(x,this.n);this.n+=x.length;" +
    "if(this.n>=2048){const o=this.b.slice(0,this.n);this.port.postMessage({t:this.t,d:o},[o.buffer]);this.n=0;}}return true;}}" +
    "registerProcessor('xl-rec',XlRec);";

  // 0.6.10: the processor is registered ONCE per AudioContext.  Every recording used to addModule() the same source again (registerProcessor('xl-rec')
  // twice in one worklet scope is forbidden by the Web Audio spec: NotSupportedError).  Chrome 156 desktop turned out to tolerate it (checked:
  // addModule() resolved three times), but a browser that follows the spec would fall back to the ScriptProcessor recorder, which calibration
  // rejects.  `workletReady` keeps one promise per context (concurrent callers share it; a failed load is forgotten so a retry can happen) and an
  // "already registered" error counts as registered.
  const workletState = typeof WeakMap === "function" ? new WeakMap() : null;
  let workletLoads = 0;
  function workletReady(ctx) {
    if (workletState && workletState.has(ctx)) return workletState.get(ctx);
    const p = (async () => {
      const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));
      workletLoads++;
      try { await ctx.audioWorklet.addModule(url); }
      catch (e) { if (!/already|duplicate|registered|same name/i.test(String(e && (e.message || e)))) throw e; }
      finally { try { URL.revokeObjectURL(url); } catch (e) {} }
      return true;
    })();
    if (workletState) { workletState.set(ctx, p); p.catch(() => { workletState.delete(ctx); }); }
    return p;
  }
  // Records `stream` in `ctx`; every chunk is stamped with the context time of its first sample.
  async function startRecorder(ctx, stream, node) {
    const src = node || ctx.createMediaStreamSource(stream), sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
    const rec = { fs: ctx.sampleRate, chunks: [], kind: null, node: null, src, sink, stop() { try { rec.node && rec.node.disconnect(); src.disconnect(); sink.disconnect(); } catch (e) {} } };
    const push = (t, d) => rec.chunks.push({ t, d });
    let ok = false;
    if (ctx.audioWorklet && ctx.audioWorklet.addModule && typeof AudioWorkletNode !== "undefined") {
      try {
        await workletReady(ctx);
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
  // Chunks -> one Float32Array on a continuous time base; t0 = context time of sample 0.
  // Overlapping chunks are TRIMMED (the first copy wins); gaps become silence and are counted (0.6.2: the 0.6.0 version copied an
  // overlapping chunk whole at the wrong place and threw "offset is out of bounds" / shifted the audio).
  // 0.6.6: Chrome's estimated CAPTURE time of each microphone buffer (MediaStreamTrackProcessor -> AudioData.timestamp, page-relative
  // like performance.now() where Chrome exposes it).  Read on a clone of the same mic track, beside the Web Audio recorder.
  function startCaptureTap(stream) {
    const P = root.MediaStreamTrackProcessor;
    if (typeof P !== "function") return { available: false, why: "MediaStreamTrackProcessor not supported" };
    const tr0 = stream && stream.getAudioTracks && stream.getAudioTracks()[0];
    if (!tr0) return { available: false, why: "no microphone track" };
    const T = { available: true, chunks: [], firstLagMs: null, stop: null, err: null };
    let clone = null, reader = null, stopped = false;
    try { clone = tr0.clone(); reader = new P({ track: clone }).readable.getReader(); } catch (e) { try { clone && clone.stop(); } catch (x) {} return { available: false, why: "processor failed: " + e }; }
    (async () => {
      try {
        while (!stopped) {
          const r = await reader.read(); if (r.done) break; const ad = r.value;
          try {
            const n = ad.numberOfFrames, buf = new Float32Array(n);
            ad.copyTo(buf, { planeIndex: 0, format: "f32-planar" });
            if (T.firstLagMs == null) T.firstLagMs = perfNow() - ad.timestamp / 1000;   // page-relative timestamps are within ~0.5 s of now
            if (T.chunks.length < 4000) T.chunks.push({ ts: ad.timestamp / 1000, sr: ad.sampleRate, data: buf });
          } finally { ad.close(); }
        }
      } catch (e) { T.err = String(e); }
    })();
    T.stop = () => { if (stopped) return; stopped = true; try { const p = reader.cancel(); if (p && p.catch) p.catch(() => {}); } catch (e) {} try { clone.stop(); } catch (e) {} };
    return T;
  }
  // Where the beeps start in the capture-timestamped audio: returns the estimated capture time (performance.now() ms) of the first beep.
  function captureArrival(T, train, fs, expectPerf) {
    if (!T || !T.available) return { ok: false, why: (T && T.why) || "not available" };
    if (T.err) return { ok: false, why: "reader error: " + T.err };
    if (!T.chunks.length) return { ok: false, why: "no audio from the processor" };
    if (!(Math.abs(T.firstLagMs) < 3000)) return { ok: false, why: "timestamps are not page-relative (" + Math.round(T.firstLagMs) + " ms off)" };
    // 0.6.12 (review): the processor may deliver 44.1 kHz while the graph runs at 48 kHz.  0.6.11 gave up ("processor rate differs") although the mic
    // heard the beeps.  Now the reference signal is rebuilt at the capture rate (same timing in seconds); all capture times are per-chunk in ms.
    const sr = T.chunks[0].sr; if (T.chunks.some((c) => c.sr !== sr)) return { ok: false, why: "the processor changed its sample rate during the capture", captureSr: sr, graphSr: fs };
    if (sr !== fs) { try { train = XL.makeSignal(train.name || "sweep120", sr); } catch (e) { return { ok: false, why: "could not rebuild the test signal at " + sr + " Hz: " + e, captureSr: sr, graphSr: fs }; } }
    let n = 0; for (const c of T.chunks) n += c.data.length;
    const all = new Float32Array(n), starts = []; let o = 0, maxJumpMs = 0;
    for (let i = 0; i < T.chunks.length; i++) {
      const c = T.chunks[i]; starts.push(o); all.set(c.data, o); o += c.data.length;
      if (i) { const want = T.chunks[i - 1].ts + T.chunks[i - 1].data.length / sr * 1000; maxJumpMs = Math.max(maxJumpMs, Math.abs(c.ts - want)); }
    }
    // expectPerf == null (0.6.10, mic test page): no expectation, search the whole capture
    const idx0 = expectPerf == null ? 0 : (expectPerf - T.chunks[0].ts) / 1000 * sr;
    const m = XL.locateTrain(all, sr, train, expectPerf == null ? { searchLo: 0, searchHi: Infinity } : { searchLo: Math.max(0, idx0 - 0.3 * sr), searchHi: idx0 + 2.0 * sr });
    if (!m.ok) return { ok: false, captureSr: sr, graphSr: fs, why: "beeps not found in the capture-timestamped audio (" + ((m.reasons && m.reasons[0]) || "?") + ")" };
    let k = 0; while (k + 1 < starts.length && starts[k + 1] <= m.lagSamples) k++;
    return { ok: true, captureSr: sr, graphSr: fs, resampled: sr !== fs, perf: T.chunks[k].ts + (m.lagSamples - starts[k]) / sr * 1000, maxJumpMs, nBursts: m.nBursts, chunks: T.chunks.length, snrDb: m.snrDb, trainZ: m.trainZ };
  }
  // Quick only: detect both waveforms in one timestamped recording and
  // map EVERY matched burst to its own microphone chunk, not the first chunk.
  // The render clock advances in blocks. Its instantaneous wall-clock
  // offset can oscillate even on a perfectly steady output. Test for a
  // shift across time, rather than mistaking the oscillation for a shift.
  function quickClockMap(offsets, startCtx) {
    const v=offsets.filter(Number.isFinite), med=a=>{const s=a.slice().sort((x,y)=>x-y);return s.length?(s[(s.length-1)>>1]+s[s.length>>1])/2:null;};
    const n=v.length, s=v.slice().sort((a,b)=>a-b);
    const range=n?s[Math.floor((n-1)*.9)]-s[Math.floor((n-1)*.1)]:null;
    const quarters=Array.from({length:4},(_,i)=>med(v.slice(Math.floor(i*n/4),Math.floor((i+1)*n/4))));
    const movement=n>=20?Math.max(...quarters)-Math.min(...quarters):null;
    const offsetMs=med(v);
    const why=n<20?"Too few audio-clock samples":!Number.isFinite(startCtx)?"Invalid scheduled audio start":range>80?"Excessive audio-clock jitter":movement>12?"Audio clock shifted during the measurement":null;
    return {ok:!why,why,n,centralRangeMs:range,quarterMediansMs:quarters,quarterMovementMs:movement,offsetMs,startPerf:why?null:startCtx*1000+offsetMs};
  }
  function quickCaptureReadings(T, startPerf, graphSr, clock) {
    const bad=why=>["sweep400","noise500"].map(signal=>({signal,capExpected:5,capTs:{available:false,why},detect:"not detected",reasons:[why]}));
    if(!T||!T.available)return bad(T?.why||"Microphone capture processor unavailable.");
    if(T.err)return bad("Microphone capture reader: "+T.err);
    if(!T.chunks.length)return bad("No microphone audio chunks received.");
    if(!Number.isFinite(T.firstLagMs)||Math.abs(T.firstLagMs)>=3000)return bad("Microphone timestamp origin mismatch: "+T.firstLagMs+" ms.");
    if(!Number.isFinite(startPerf))return bad((clock?.why||"Invalid audio-clock mapping")+"; "+JSON.stringify(clock||{}));
    const sr=T.chunks[0].sr;
    if(!(sr>0)||T.chunks.some(c=>c.sr!==sr||!Number.isFinite(c.ts)))return bad("Microphone sample rate or timestamps changed.");
    const starts=[],all=new Float32Array(T.chunks.reduce((n,c)=>n+c.data.length,0));
    let offset=0,maxJumpMs=0;
    for(let i=0;i<T.chunks.length;i++){
      const c=T.chunks[i];starts.push(offset);all.set(c.data,offset);offset+=c.data.length;
      if(i){const p=T.chunks[i-1];maxJumpMs=Math.max(maxJumpMs,Math.abs(c.ts-p.ts-p.data.length/sr*1000));}
    }
    if(maxJumpMs>20)return bad("Microphone timestamps jumped more than 20 ms.");
    const at=sample=>{
      let lo=0,hi=starts.length;
      while(lo+1<hi){const mid=(lo+hi)>>1;if(starts[mid]<=sample)lo=mid;else hi=mid;}
      return T.chunks[lo].ts+(sample-starts[lo])/sr*1000;
    };
    const med=values=>{const v=values.slice().sort((a,b)=>a-b);return (v[(v.length-1)>>1]+v[v.length>>1])/2;};
    const idx0=(startPerf-T.chunks[0].ts)/1000*sr;
    const train=XL.makeQuickTrain(sr);
    return train.templates.map(t=>{
      const m=XL.locateTrain(all,sr,t,{searchLo:Math.max(0,idx0-0.15*sr),searchHi:idx0+1.8*sr});
      const A={signal:t.name,capExpected:t.starts.length,capFlow:true,engine:"webaudio",recKind:"capture-timestamps",detect:m.ok?"heard":(m.ambiguous||m.delayStep?"heard, rejected":"not detected"),measure:m,reasons:m.reasons||[]};
      if(!m.ok){A.capTs={available:false,why:A.reasons[0]||"No consistent signal."};return A;}
      const delays=m.bursts.map(b=>at(b.sample)-startPerf-b.expectedSample/sr*1000);
      const loop=med(delays),spread=Math.max(...delays)-Math.min(...delays);
      A.capBursts=m.nBursts;A.capSnrDb=m.snrDb;A.burstDelaysMs=delays;A.burstSpreadMs=spread;
      if(!Number.isFinite(loop)||spread>15){A.capTs={available:false,why:"Individual burst timestamps disagree ("+spread.toFixed(1)+" ms)."};A.reasons=[A.capTs.why];return A;}
      A.capLoopMs=loop;A.capTs={available:true,captureLoopMs:loop,loopStartMs:loop,maxJumpMs,nBursts:m.nBursts,snrDb:m.snrDb,captureSr:sr,graphSr,resampled:sr!==graphSr,chunks:T.chunks.length};
      A.level=m.nBursts===t.starts.length?"high":"ok";
      return A;
    });
  }
  function assemble(rec) {
    const ch = rec.chunks.slice().sort((a, b) => a.t - b.t), fs = rec.fs;
    if (!ch.length) return { samples: new Float32Array(0), t0: 0, fs, gaps: 0, maxGapMs: 0, gapMs: 0, overlaps: 0, maxOverlapMs: 0 };
    const t0 = ch[0].t; let cur = 0, gaps = 0, maxGap = 0, gapTotal = 0, overlaps = 0, maxOv = 0;
    const plan = [];
    for (const c of ch) {
      const idx = Math.round((c.t - t0) * fs), len = c.d.length;
      if (idx > cur + 4) { gaps++; maxGap = Math.max(maxGap, idx - cur); gapTotal += idx - cur; }
      if (idx + len <= cur) { overlaps++; maxOv = Math.max(maxOv, len); continue; }   // wholly covered already
      const skip = Math.max(0, cur - idx);                                                // leading samples we already have
      if (skip > 4) { overlaps++; maxOv = Math.max(maxOv, skip); }
      const at = Math.max(idx, cur);
      plan.push({ at, skip, c }); cur = at + len - skip;
    }
    const out = new Float32Array(cur);
    for (const p of plan) out.set(p.skip ? p.c.d.subarray(p.skip) : p.c.d, p.at);
    return { samples: out, t0, fs, gaps, maxGapMs: maxGap / fs * 1000, gapMs: gapTotal / fs * 1000, overlaps, maxOverlapMs: maxOv / fs * 1000 };
  }

  class AutoSync {
    static get ROUTE_STEP_MS() { return 40; }
    static get AGREE_MS() { return 25; }      // two independent readings must agree within this (0.6.2: was 30, and one reading was enough when "high")
    static get SONG_WAIT_MAX_MS() { return 120000; }
    // Is there enough of this song left for one show-relative capture (about 13 s plus the reference windows)?
    static songWindow(pos, durSec) {
      if (pos == null || !isFinite(pos) || !isFinite(durSec)) return { ok: false, why: "unknown" };
      if (pos < 0.8) return { ok: false, why: "starting" };
      if (durSec - pos < 19) return { ok: false, why: "ending" };
      return { ok: true };
    }
    static get AGREE_LISTEN_MS() { return 20; }
    static get CLOSE_MS() { return 10; }      // "high" needs them this close
    // deps: { AC, actx (the Web Audio player's context or null), wap (WebAudioPlayer or null), el (the show <audio> element),
    //         client (PhoneSyncClient), platform, getOffsetMs(), setOffsetMs(ms), audioBase, onProgress(text, frac), simRoom }
    constructor(deps) { this.d = deps; this.aborted = false; this.busy = false; }

    static secure() { return !!(root.isSecureContext && root.navigator && navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }
    abort(reason) {
      this.cancelReason = reason || "unspecified cancellation"; this._log("Auto-sync cancelled: "+this.cancelReason);
      this.aborted = true;
      try { if (this._ownSource) this._ownSource.stop(); } catch (e) {}
      try { if (this._ce) this._ce.pause(); } catch (e) {}
      if (this._ownWake) this._ownWake();
    }
    _ownWait(ms) {
      return new Promise((resolve) => {
        const done = () => { clearTimeout(timer); this._ownWake = null; resolve(); };
        const timer = setTimeout(done, ms);
        this._ownWake = done; if (this.aborted) done();
      });
    }
    _audioSnapshot(label) { try { if (this.d.audioSnapshot) this.d.audioSnapshot(label, this.ctx); } catch (e) {} }
    _say(text, frac) { if (this.d.onProgress) try { this.d.onProgress(text, frac); } catch (e) {} }
    _check() { if (this.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true }); }

    // ---- microphone ---------------------------------------------------------------------------------------------
    async _openMic() {
      if (this.d.simRoom) { const st = this.d.simRoom.micSettings || {}; return { stream: null, note: "simulated room", settings: st, requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, latency: { ideal: 0 } }, retried: st.echoCancellation === true ? "still on" : false, label: "", outLabels: [], processing: st.echoCancellation === true || st.noiseSuppression === true || st.autoGainControl === true }; }
      const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, latency: { ideal: 0 } };
      // 0.6.6: on Android below 12, Chrome selects a "communication device" whenever a mic opens, and the default choice prefers a
      // Bluetooth headset (it starts Bluetooth SCO = call mode).  When the phone's own microphone is already known (permission given
      // before), open it directly instead of opening the default first.
      let stream = null, direct = false, strictInfo = null;
      const strict = !!this.d.micStrict;
      try {
      if(this.d.platform==="ios" && this.d.wap && !strict){const g=await getMic({},false);stream=g.stream;const tr=stream.getAudioTracks()[0];if(!tr)throw Error("No microphone track");const settings=tr.getSettings();this._log("Safari system-selected microphone: "+(tr.label||"unnamed")+"; "+AutoSync.settingsLine(settings));return {stream,settings,label:tr.label||"",note:"System-selected microphone; no forced device or profile",outLabels:[],requested:base,processing:settings.echoCancellation===true||settings.noiseSuppression===true||settings.autoGainControl===true,report:micReport(g.info,settings)};}
      try {
        const d0 = await navigator.mediaDevices.enumerateDevices();
        const p0 = d0.some((x) => x.kind === "audioinput" && x.label) ? XL.pickMic(d0) : null;
        if (p0 && p0.deviceId && !p0.btOnly) { const g = await getMic({ deviceId: { exact: p0.deviceId } }, strict); stream = g.stream; strictInfo = g.info; direct = true; }
      } catch (e) { stream = null; }
      if (!stream) { const g = await getMic({}, strict); stream = g.stream; strictInfo = g.info; }
      let note = direct ? "opened the phone's own microphone directly" : "", pick = null, btOut = false, outLabels = [];
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        pick = XL.pickMic(devs);
        outLabels = devs.filter((x) => x.kind === "audiooutput" && x.label).map((x) => x.label);
        btOut = devs.some((x) => x.kind === "audiooutput" && /blue|a2dp|airpods|buds|\bcar\b|carplay|android auto/i.test(x.label || ""));
        const cur = stream.getAudioTracks()[0], curId = cur && cur.getSettings && cur.getSettings().deviceId;
        if (pick.deviceId && pick.deviceId !== curId && curId !== undefined) {
          const g2 = await getMic({ deviceId: { exact: pick.deviceId } }, strict), s2 = g2.stream; strictInfo = g2.info;
          stopMicStream(stream); stream = s2; note = "using the phone's own microphone";
        } else if (pick.btOnly) note = "only a Bluetooth microphone is available: the car/headset may switch to call quality during the test";
      } catch (e) { note = "could not choose a microphone: " + e; }
      const tr = stream.getAudioTracks()[0];
      let settings = tr && tr.getSettings ? tr.getSettings() : {}, retried = false;
      // Some phones keep voice processing on although we asked for none: ask once more on the live track and re-read.
      if (tr && tr.applyConstraints && (settings.echoCancellation === true || settings.noiseSuppression === true || settings.autoGainControl === true)) {
        try { await tr.applyConstraints({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }); retried = true; settings = tr.getSettings(); } catch (e) { retried = "failed: " + e; }
      }
      const processing = settings.echoCancellation === true || settings.noiseSuppression === true || settings.autoGainControl === true;
      return { stream, note, settings, label: (tr && tr.label) || "", pick, btOut, outLabels, requested: base, retried, processing, strict: strictInfo, report: micReport(strictInfo, settings) };
      } catch (e) { stopMicStream(stream); throw e; }
    }
    // The track settings as one short line (what Chrome says it really did), for the readout and status.json.
    static settingsLine(st) {
      if (!st) return "";
      const f = (k, v) => (v === undefined ? "" : k + ":" + (typeof v === "number" ? Math.round(v * 1000) / 1000 : v) + " ");
      return (f("ec", st.echoCancellation) + f("ns", st.noiseSuppression) + f("agc", st.autoGainControl) + f("lat", st.latency) + f("sr", st.sampleRate) + f("ch", st.channelCount) + f("id", st.deviceId ? String(st.deviceId).slice(0, 8) : undefined)).trim();
    }
    // The microphone's own delay is what the chirp cannot see.  Order of trust: measured on this phone (mode "mic", stored),
    // then what the track reports, then a typical value.  Returns { ms, source, uncMs }.
    // 0.6.7: a stored baseline is only reused for the SAME capture path: engine, recorder, sample rate, processing flags, channel count, device.
    static micSig(settings, rate, engine, recKind) {
      const st = settings || {};
      return ["eng:" + (engine || "?"), "rec:" + (recKind || "?"), "sr:" + (rate || 0), "ec:" + st.echoCancellation, "ns:" + st.noiseSuppression, "agc:" + st.autoGainControl, "ch:" + (st.channelCount == null ? "?" : st.channelCount), "id:" + (st.deviceId ? String(st.deviceId).slice(0, 8) : "?")].join(" ");
    }
    _micLatency(settings, ctx, label, sig) {
      const stAny = AutoSync.loadMicCal(label, ctx && ctx.sampleRate);
      const st = stAny && sig && stAny.sig === sig ? stAny : null;
      this._baselineNote = stAny && !st ? "the saved microphone baseline was measured with a different capture setup (" + (stAny.sig || "an older version, no setup recorded") + "), so it is not used: measure it again (Step 1)" : null;
      if (st) return { ms: st.ms, source: "measured", uncMs: 15, measuredAt: st.t, baseClaimMs: st.claimMs };
      if (this.d.simRoom) return { ms: this.d.simRoom.micAssumedMs != null ? this.d.simRoom.micAssumedMs : 25, source: this.d.simRoom.micUnknown ? "assumed" : "sim", uncMs: 15 };
      if (settings && typeof settings.latency === "number" && settings.latency > 0 && settings.latency < 0.2)
        return { ms: settings.latency * 1000, source: "reported", uncMs: 60 };   // 0.6.2: baseLatency is an OUTPUT-side figure, not added here any more
      const typical = { android: 25, ios: 20, desktop: 20 }[this.d.platform] || 25;
      return { ms: typical, source: "assumed", uncMs: this.d.platform === "android" ? 100 : 40 };
    }
    // Only the player sets storageMode from its AudioContext configuration.
    // Standalone/legacy callers retain their original keys.
    static storageKey(key) {
      const mode = AutoSync.storageMode;
      return /^(interactive|balanced|playback|default)$/.test(mode || "") ? key + "." + mode : key;
    }
    static micKey() { return AutoSync.storageKey("phonesync.micLat.v2"); }   // v1 (0.6.1) values were measured with an unsound method and are ignored (and deleted)
    static loadMicCal(label, rate) {
      try { root.localStorage.removeItem("phonesync.micLat.v1"); } catch (e) {}
      try {
        const st = JSON.parse(root.localStorage.getItem(AutoSync.micKey()) || "null");
        if (st && typeof st.ms === "number" && st.ms >= 0 && st.ms < 800 && (st.label || "") === (label || "") && (!st.rate || !rate || st.rate === rate)) return st;
      } catch (e) {}
      return null;
    }
    static saveMicCal(ms, label, rate, extra) { try { root.localStorage.setItem(AutoSync.micKey(), JSON.stringify(Object.assign({}, extra || {}, { ms: Math.round(ms), label: label || "", rate: rate || 0, t: Date.now() }))); } catch (e) {} }
    static forgetMicCal() { try { root.localStorage.removeItem(AutoSync.micKey()); } catch (e) {} }

    // ---- 0.6.11: capture-timestamp flow ------------------------------------------------------------------------------------------------------
    // Needs the Web Audio engine (the beeps are scheduled on the audio clock) and MediaStreamTrackProcessor.  Anything else keeps the 0.6.10 behaviour.
    _capFlowAvailable() { const d = this.d; return !!(d.wap && d.captureFlow !== false && (d.simRoom ? d.simRoom.capTs : typeof root.MediaStreamTrackProcessor === "function")); }
    _signalFor(attempt) {
      const d = this.d;
      if (d.quick) return ["sweep400", "noise500"][attempt % 2];
      if (d.signal && d.signal !== "auto" && XL.SIGNALS[d.signal]) return d.signal;
      if (this._capFlowActive) return ["sweep400", "noise500"][attempt % 2];
      return "sweep120";
    }
    _needTwoSignals() { const d = this.d; return !!this._capFlowActive && (d.quick || !(d.signal && d.signal !== "auto" && XL.SIGNALS[d.signal])); }
    _log(text) { try { if (this.d.log) this.d.log(text); } catch (e) {} }
    // ---- 0.6.12: verified totals for UNNAMED outputs (Chrome on Android gives most Bluetooth speakers and cars no name).  A profile is recognised
    // by a fingerprint: route class + Chrome's smoothed claim when it was verified (+ channels, sample rate, baseLatency, any label / groupId).
    // Restore automatically only when the class (and any label / groupId) matches and the claim is within 25 ms; a same-class but different claim
    // only ever PROMPTS ("Same speaker as last time?").  The phone speaker ("local") never uses this: 0 is right there.  Up to 5, newest first.
    static unnamedKey() { return AutoSync.storageKey("phonesync.unnamedVer.v1"); }
    static UNNAMED() { return { matchMs: 25, max: 5, replaceMs: 25 }; }
    static loadUnnamed(store) { try { const st = store || (typeof localStorage !== "undefined" ? localStorage : null); const v = JSON.parse((st && st.getItem(AutoSync.unnamedKey())) || "[]"); return Array.isArray(v) ? v.filter((p) => p && isFinite(p.totalMs) && isFinite(p.claimMs)) : []; } catch (e) { return []; } }
    static saveUnnamed(list, store) { try { const st = store || localStorage; st.setItem(AutoSync.unnamedKey(), JSON.stringify(list)); } catch (e) {} }
    // fp: { cls, claimMs, ch, sr, baseMs, label, groupId }
    static fpMismatch(p, fp) {
      if (p.cls !== fp.cls) return "class";
      if (p.label && fp.label && p.label !== fp.label) return "label";
      if (p.groupId && fp.groupId && p.groupId !== fp.groupId) return "groupId";
      if (p.sr && fp.sr && p.sr !== fp.sr) return "sample rate";
      if (p.ch && fp.ch && p.ch !== fp.ch) return "channels";
      return null;
    }
    static matchUnnamed(list, fp, o) {
      o = Object.assign(AutoSync.UNNAMED(), o || {});
      if (!fp || fp.cls !== "bt" || !isFinite(fp.claimMs)) return { action: "none", why: fp && fp.cls === "local" ? "phone speaker: nothing to restore" : "no stable claim" };
      const same = (list || []).filter((p) => !AutoSync.fpMismatch(p, fp));
      if (!same.length) return { action: "none", why: "no remembered unnamed " + fp.cls + " output" };
      const scored = same.map((p) => ({ p, d: Math.abs(p.claimMs - fp.claimMs) })).sort((a, b) => a.d - b.d);
      if (scored[0].d <= o.matchMs) return { action: "restore", profile: scored[0].p, diffMs: fp.claimMs - scored[0].p.claimMs };
      const recent = same.slice().sort((a, b) => (b.t || 0) - (a.t || 0))[0];
      return { action: "prompt", profile: recent, diffMs: fp.claimMs - recent.claimMs };
    }
    static addUnnamed(list, fp, totalMs, now, o) {
      o = Object.assign(AutoSync.UNNAMED(), o || {});
      if (!fp || fp.cls !== "bt" || !isFinite(fp.claimMs)) return list || [];
      const keep = (list || []).filter((p) => AutoSync.fpMismatch(p, fp) || Math.abs(p.claimMs - fp.claimMs) > o.replaceMs);   // the same speaker again replaces its old profile
      const p = Object.assign({}, fp, { claimMs: Math.round(fp.claimMs * 10) / 10, totalMs: Math.round(totalMs), t: now || Date.now() });
      return [p].concat(keep.sort((a, b) => (b.t || 0) - (a.t || 0))).slice(0, o.max);
    }
    static capKey() { return AutoSync.storageKey("phonesync.capBase.v1"); }
    static loadCapBase(label, rate) {
      try { const st = JSON.parse(root.localStorage.getItem(AutoSync.capKey()) || "null"); if (st && typeof st.loopMs === "number" && st.loopMs >= 0 && st.loopMs < 800 && (st.label || "") === (label || "") && (!st.rate || !rate || st.rate === rate)) return st; } catch (e) {}
      return null;
    }
    static saveCapBase(b) { try { root.localStorage.setItem(AutoSync.capKey(), JSON.stringify(Object.assign({}, b, { t: Date.now() }))); } catch (e) {} }
    static forgetCapBase() { try { root.localStorage.removeItem(AutoSync.capKey()); } catch (e) {} }
    // The claim from normal playback BEFORE the microphone opened (the player keeps a ring of recent claims), else the route probe taken just before.
    _preClaim(before, preferCurrent) {
      const w = this.d.wap; let pc = w && w.preMicClaim ? w.preMicClaim() : null;
      if (!pc && before && before.med != null && isFinite(before.med)) pc = { ms: Math.round(before.med * 10) / 10, n: before.n, rangeMs: Math.round((before.max - before.min) * 10) / 10, stable: before.max - before.min < 40, src: "route probe just before the mic (the player was not playing)" };
      // The playback history is smoothed and can remain stale even when a current
      // probe is steady. For Step 2 compare like with like; retain the old value for diagnostics.
      if (preferCurrent && pc && before && Number.isFinite(before.med) && before.n >= 8 && Number.isFinite(before.max - before.min) && before.max - before.min <= 20 && Math.abs(pc.ms - before.med) > 40) {
        this._log("Step 2: historical playback claim " + Math.round(pc.ms) + " ms disagrees with steady current pre-mic probe " + Math.round(before.med) + " ms; using current probe for route comparison only");
        pc = { ms: before.med, n: before.n, rangeMs: before.max - before.min, stable: true, src: "current pre-mic probe (historical playback estimate differs)", historicalMs: pc.ms };
      }
      return pc;
    }
    // 0.6.13: for "is this the phone speaker?" use the CURRENT output reading, never the 20 s median (that can still be Bluetooth after you just turned it off).
    static freshSpeakerClaim(inp) {
      const probe = inp && inp.routeBefore && isFinite(inp.routeBefore.med) ? inp.routeBefore : null;
      const since = inp && inp.lastRouteAt ? (inp.now || 0) - inp.lastRouteAt : Infinity;
      const settling = !(since > 3000) || (probe && probe.max - probe.min > 40);
      if (!probe) return { ms: null, src: "none", settling: true, sinceRouteMs: isFinite(since) ? since : null };
      return { ms: probe.med, src: "current output reading (just before the test)", n: probe.n, rangeMs: probe.max - probe.min, settling, sinceRouteMs: isFinite(since) ? since : null };
    }
    _freshSpeakerClaim(before) {
      const w = this.d.wap, now = (w && w.perfNow) ? w.perfNow() : (typeof performance !== "undefined" ? performance.now() : Date.now());
      return AutoSync.freshSpeakerClaim({ routeBefore: before, lastRouteAt: w && w.lastRouteChangeAt, now });
    }
    _btRefuse(ms, src) {
      return "the phone says its sound output is delayed by " + Math.round(ms) + " ms right now (" + (src || "current reading") + "), which exceeds the conservative Step 1 safety limit. High delay can also occur on the built-in speaker; it does not prove Bluetooth is connected. Confirm Bluetooth is off (or unplug from the car), turn the car radio down, and tap Step 1 again. If the report remains high, use manual timing for now";
    }
    async _ensureSpeakerRoute(rt) {
      const allow = this.d.simRoom && this.d.simRoom.micAllowBt;
      const waitMs = this.d.speakerWaitMs != null ? this.d.speakerWaitMs : 4000;
      let fresh = this._freshSpeakerClaim(rt.before);
      if (!allow && fresh.settling) {
        this._say("Checking the speaker...", 0.04);
        await new Promise((r) => setTimeout(r, waitMs));
        if (this.aborted) return fresh;
        rt.before = await this._sampleRoute(600);
        fresh = this._freshSpeakerClaim(rt.before);
      }
      return fresh;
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
    // 0.6.8: ONE compensation value.  The residual is measured against the latency the player is APPLYING right now (locked,
    // held or followed), not a fresh browser reading: otherwise a locked 300 ms vs Chrome's current 135 ms would suggest +165 too much.
    // Falls back to the browser's reading only when the player is not running (no recent claim).
    _outLatencySec() {
      const w = this.d.wap;
      if (w && w.audibleLatency != null && w.claimAt != null && perfNow() - w.claimAt < 2000) { this.claimSrc = "player (applied" + (w._lock ? ", locked" : "") + ")"; return w.audibleLatency; }
      this.claimSrc = "browser reading (player not running)";
      return this._rawOutLatencySec();
    }
    _rawOutLatencySec() {   // what the browser reports right now (route watch: did opening the mic change the output?)
      const c = this.ctx; let lat = null;
      if (this.d.preferReportedLatency && Number.isFinite(c.outputLatency) && c.outputLatency >= 0 && c.outputLatency < 1.5) {
        lat = c.outputLatency + (c.baseLatency || 0);
      } else if (typeof c.getOutputTimestamp === "function") {
        const ts = c.getOutputTimestamp();
        if (ts && ts.contextTime > 0 && ts.performanceTime > 0) { lat = c.currentTime - (ts.contextTime + (perfNow() - ts.performanceTime) / 1000); if (!(lat > -0.05 && lat < 1.5)) lat = null; }
      }
      if (lat === null) lat = (c.outputLatency || 0) + (c.baseLatency || 0);
      const w = this.d.wap;
      if (w && w._out && w._out === w._dest) lat += w.streamExtraSec || 0;
      return lat;
    }

    // ---- route watching (0.6.2) ----------------------------------------------------------------------------------------------
    // Opening the microphone can switch a Bluetooth output from music (A2DP) to hands-free (HFP): different delay, and the
    // music goes back to A2DP when the mic closes, so a perfectly clean measurement would describe the wrong path.  We cannot see
    // the Bluetooth profile, but we can see the output latency the browser reports: before the mic opens, after it settled,
    // during every attempt and after it closed.  A step bigger than ROUTE_STEP_MS, a lost mic track or a device-change event
    // during the beeps => the result is refused.
    _probeMs() {
      let v = this._rawOutLatencySec() * 1000; const room = this.d.simRoom;
      if (room && room.routeJumpMs && this._simMicOpen) v += room.routeJumpMs;   // test hook: the output changes while the mic is open
      return v;
    }
    _routeVerifiable() { const c = this.ctx; return !!c && (typeof c.getOutputTimestamp === "function" || c.outputLatency != null); }
    async _sampleRoute(ms) {
      const xs = [], reported=[], t0 = perfNow();
      do { xs.push(this._probeMs()); if(this.d.platform==="ios"&&!this.d.simRoom&&Number.isFinite(this.ctx.outputLatency)&&this.ctx.outputLatency>=0&&this.ctx.outputLatency<1.5)reported.push(this.ctx.outputLatency*1000); await sleep(60); } while (perfNow() - t0 < ms);
      const ordered=xs.slice(), median=v=>{const s=v.slice().sort((a,b)=>a-b);return s[s.length>>1];};
      xs.sort((a, b) => a - b);
      const out={ med: xs[xs.length >> 1], min: xs[0], max: xs[xs.length - 1], n: xs.length };
      if(reported.length)out.reportedOutputMs=median(reported);
      if(this.d.platform==="ios"&&!this.d.simRoom){out.graphRate=this.ctx.sampleRate;out.sessionType=root.navigator?.audioSession?.type||null;}
      // Quick-only corroboration: keep the full range, but record the central
      // range and time-ordered half medians for a longer independent probe.
      if (this.d.quick && xs.length>=15) {
        const k=Math.floor(xs.length*0.1), m=ordered.length>>1;
        out.centralRange=xs[xs.length-1-k]-xs[k];
        out.halfDelta=Math.abs(median(ordered.slice(0,m))-median(ordered.slice(m)));
      }
      return out;
    }
    // Delay magnitude is not Bluetooth detection. Keep the legacy profile
    // key format below for compatibility, but never use it as hardware proof.
    static delayClass(ms) { return !Number.isFinite(ms) ? "unknown" : ms < 90 ? "low" : "high"; }
    static routeSig(outLabels, latMs) {   // what the output "is", as far as a web page can tell: device names + a coarse latency class
      const cls = latMs == null ? "?" : latMs < 90 ? "local" : "bt";   // two classes only: Chrome's claim for one Bluetooth speaker varies 190-310 ms between runs
      return (outLabels && outLabels.length ? outLabels.slice().sort().join("|") : "unnamed") + "#" + cls;
    }
    static routeKey() { return "phonesync.offByRoute.v3"; }   // 0.6.6: v2 held the +260 Bluetooth preset, which was wrong (0 is right): dropped
    static saveRouteOffset(engine, sig, ms) { try { const o = JSON.parse(root.localStorage.getItem(AutoSync.routeKey()) || "{}"); o[engine + "@" + sig] = { ms, t: Date.now() }; root.localStorage.setItem(AutoSync.routeKey(), JSON.stringify(o)); } catch (e) {} }
    static loadRouteOffset(engine, sig) { try { const o = JSON.parse(root.localStorage.getItem(AutoSync.routeKey()) || "{}"); return o[engine + "@" + sig] || null; } catch (e) { return null; } }
    // state of the microphone track right now (call BEFORE _closeMic)
    _micState(mic) {
      const tr = mic && mic.stream && mic.stream.getAudioTracks ? mic.stream.getAudioTracks()[0] : null;
      if (!tr) return null;
      let id; try { id = tr.getSettings && tr.getSettings().deviceId; } catch (e) {}
      return { state: tr.readyState, muted: tr.muted, id };
    }
    _evalRoute(rt, results, mic, capFlow) {
      const base = rt.before.med; let delta = 0;
      const seen = [rt.open.med, rt.after && rt.after.med].concat(results.map((r) => r.latMedMs)).filter((x) => x != null && isFinite(x));
      for (const x of seen) delta = Math.max(delta, Math.abs(x - base));
      let step = 0; for (const r of results) if (r.latMaxMs != null) step = Math.max(step, r.latMaxMs - r.latMinMs);
      rt.deltaMs = delta; rt.stepMs = step;
      // The microphone's state is taken BEFORE we stop it (rt.micEnd, see _micState): stopping a track sets readyState to "ended" at once,
      // so reading it afterwards would make every clean run look like "the microphone stopped" (0.6.2 pre-release bug, fixed).
      const me = rt.micEnd;
      if (me && ((me.state && me.state !== "live") || me.muted === true || rt.micEndedEarly)) rt.trackLost = true;
      if (me && rt.micDeviceId && me.id && me.id !== rt.micDeviceId) rt.trackLost = true;
      const safari=this.d.platform==="ios"&&!this.d.simRoom;
      rt.verifiable = !safari && this._routeVerifiable();
      const why = [];
      if (capFlow) { const dur = results.map((r) => r.latMedMs).filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); rt.callShiftMs = dur.length ? base - dur[dur.length >> 1] : null; }   // 0.6.11: informational: Chrome's claim moves when the mic opens, and nothing here uses it
      if (!capFlow && (rt.verifiable||safari) && delta > AutoSync.ROUTE_STEP_MS) why.push("the phone's output delay changed by " + Math.round(delta) + " ms while the microphone was on (Bluetooth can switch to call mode when the mic opens, which is not how the music will play)");
      if (!capFlow && (rt.verifiable||safari) && step > 2 * AutoSync.ROUTE_STEP_MS) why.push("the output delay jumped by " + Math.round(step) + " ms during the beeps");
      if(this.d.platform==="ios"&&!this.d.simRoom){const values=[rt.before?.reportedOutputMs,rt.open?.reportedOutputMs,rt.after?.reportedOutputMs];this._log("Safari raw outputLatency before/open/after: "+values.map(v=>Number.isFinite(v)?v.toFixed(1):"?").join(" / ")+" ms; mic "+AutoSync.settingsLine(mic&&mic.settings));if(values.every(Number.isFinite)&&Math.max(...values)-Math.min(...values)>40)why.push("Safari reported a different output delay while recording; playback route not verified");}
      if(safari){const rates=[rt.before,rt.open,rt.after].map(x=>x?.graphRate).filter(Number.isFinite);if(new Set(rates).size>1)why.push("Safari audio graph sample rate changed while opening or closing the microphone");if(rt.eventsBefore>0)why.push("Safari reported an audio device change outside the chirp window; the playback route cannot be verified");this._log("Safari graph rates before/open/after: "+rates.join(" / ")+" Hz; physical route unverified");}
      if (rt.eventsDuring > 0) why.push("the phone reported an audio device change during the beeps");
      if (rt.trackLost) why.push("the microphone stopped or switched");
      rt.changed = why.length > 0; rt.why = why;
      return rt;
    }

    // ---- the public entry --------------------------------------------------------------------------------------------
    // mode "own" | "mic" | "listen".  Resolves with a result object (never rejects except for programming errors).
    async run(mode) {
      if (this.busy) return { ok: false, error: "busy" };
      this.busy = true; this.aborted = false; this.cancelReason = null; this.selectingMic = false; this._simMicOpen = false;
      const R = { ok: false, mode, quick: !!this.d.quick, engineName: null, level: "low", applied: false, offsetMs: null, reasons: [], attempts: [] };
      const rt = R.route = { verifiable: true, changed: false, eventsBefore: 0, eventsDuring: 0, why: [] };
      let mic = null, devHandler = null, phase = "before", micHeld = false, captureSession = false;
      const engine0 = this.d.getEngine ? this.d.getEngine() : null; R.engineName = engine0;
      try {
        if (!AutoSync.secure() && !this.d.simRoom) { R.error = "insecure"; R.reasons.push("the microphone needs the secure (https) address"); return R; }
        if (!this.ctx) this.prepare();
        if (this.ctx.state !== "running") { try { await this.ctx.resume(); } catch (e) {} }
        try { if (root.navigator && navigator.mediaDevices && navigator.mediaDevices.addEventListener) { devHandler = () => { if (phase === "during") rt.eventsDuring++; else rt.eventsBefore++; }; navigator.mediaDevices.addEventListener("devicechange", devHandler); } } catch (e) {}
        if (this.d.simRoom && this.d.simRoom.deviceChangeDuring) setTimeout(() => { if (phase === "during") rt.eventsDuring++; }, this.d.simRoom.deviceChangeDuring);
        this._say("Checking the audio output...", 0.03);
        rt.before = await this._sampleRoute(600); this._check();
        // 0.6.13: Step 1 uses a FRESH output reading (and waits if the output just changed).  The 20 s pre-mic median is not used for this decision.
        if (mode === "mic") {
          const fresh = await this._ensureSpeakerRoute(rt); R.freshClaim = fresh;
          if (fresh && fresh.ms >= 130 && !(this.d.simRoom && this.d.simRoom.micAllowBt)) {
            R.btOutput = true; R.reasons.unshift(this._btRefuse(fresh.ms, fresh.src));
            this._log("Step 1 refused: current output reading " + Math.round(fresh.ms) + " ms (" + fresh.src + (fresh.sinceRouteMs != null ? ", " + Math.round(fresh.sinceRouteMs) + " ms after the last output change" : "") + ")");
            R.debug = this._debug(R, [], mic); return R;
          }
        }
        // 0.6.11: the claim from normal playback, taken BEFORE the microphone opens (Chrome's claim while it is open is call-mode nonsense on Bluetooth)
        this._capFlowActive = (mode === "own" || mode === "mic") && this._capFlowAvailable(); R.capFlow = this._capFlowActive;
        if (R.quick && !this._capFlowActive) { R.error = "quick-unsupported"; R.reasons.push("This browser does not expose microphone capture timestamps."); return R; }
        if (this._capFlowActive) { R.preClaim = this._preClaim(rt.before, mode === "own"); try { this.d.wap.holdForMic(true); micHeld = true; } catch (e) {} }
        this._say("Allow the microphone when your phone asks", 0.05);
        this._audioSnapshot("calibration before mic");
        this.selectingMic = true; R.failureStage = "opening microphone";
        if (!this.d.simRoom) { captureSession = true; prepareCaptureSession(); }
        mic = await this._openMic(); R.micOpened = true; R.micLabel=mic.label||""; this._check(); this._simMicOpen = true;
        this._audioSnapshot("calibration mic opened");
        R.micNote = mic.note || ""; R.micLabel = mic.label || ""; R.echoCancellation = mic.settings && mic.settings.echoCancellation;
        try { const t0 = mic.stream && mic.stream.getAudioTracks()[0]; rt.micDeviceId = t0 && t0.getSettings().deviceId; if (t0 && t0.addEventListener) t0.addEventListener("ended", () => { if (!mic.closing) rt.micEndedEarly = true; }); } catch (e) {}
        // let the microphone (and any Bluetooth profile switch it causes) settle BEFORE the beeps
        this._say("Letting the microphone settle...", 0.08);
        await sleep(R.quick ? 700 : 1200); this._check();
        rt.open = await this._sampleRoute(500); this._check();
        this._audioSnapshot("calibration mic settled");
        this.selectingMic=false; R.failureStage="recording test signals";
        phase = "during";
        const maxTry = mode === "listen" || this._capFlowActive ? 4 : 3, results = [];
        const agreeMs = mode === "listen" ? AutoSync.AGREE_LISTEN_MS : AutoSync.AGREE_MS;
        const capAgree = () => { if (R.quick) { const q=AutoSync.quickCaptureDecision(results,rt,mic); return q.ok && !q.weak; } const q = XL.pickCapturePair(results.filter((r) => r.capLoopMs != null && r.capBursts != null).map((r) => ({ signal: r.signal, loopMs: r.capLoopMs, nBursts: r.capBursts })), this._needTwoSignals()); return !!(q.pair && q.pair.d <= XL.CAP_LIMITS.agreeMs); };
        const agree = () => { if (this._capFlowActive) return capAgree(); const g = results.filter((r) => r.level !== "low" && r.offsetMs != null && r.measuredMs != null); for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (Math.abs(g[i].measuredMs - g[j].measuredMs) <= agreeMs) return true; return false; };
        if (R.quick) { results.push(...await this._runQuick(mic)); } else for (let k = 0; k < maxTry; k++) {
          this._check();
          const one = mode === "listen" ? await this._runListen(mic) : await this._runOwn(mic, k, mode === "mic");
          R.attempts.push(one); results.push(one);
          if (one.error) break;
          if (agree()) break;                    // two independent readings that agree: enough
          if (k + 1 < maxTry) { this._say(k === 0 ? "Measuring a second time to be sure..." : "Not consistent yet - one more time", 0.5); await sleep(900); }
        }
        R.failureStage="restoring playback";
        phase = "after";
        rt.micEnd = this._micState(mic);          // while it is still open: compared with how it started, in _evalRoute
        // close the microphone BEFORE anything is changed, let the output settle, look at the route again
        this._closeMic(mic); this._simMicOpen = false;
        if (captureSession) setAudioSession("playback");
        this._mute(false);
        if (micHeld) { try { this.d.wap.holdForMic(false); } catch (e) {} micHeld = false; }
        this._say("Checking the audio output again...", 0.92);
        await sleep(1000); this._check();
        rt.after = await this._sampleRoute(500);
        this._audioSnapshot("calibration mic closed");
        this._evalRoute(rt, results, mic, this._capFlowActive);
        R.attempts = results.length;
        // 0.6.8: "the beeps were not detected" vs "they were heard but the measurement was rejected" are different problems for the user
        R.detection = results.some((r) => r.detect === "heard" || r.detect === "heard, rejected") ? "heard" : results.some((r) => r.detect === "not detected") ? "not detected" : "n/a";
        if (this._capFlowActive) {
          if (R.quick) this._finishQuick(R, results, mic); else if (mode === "mic") this._finishCapBase(R, results, mic); else this._finishCapOwn(R, results, mic);
          R.debug = this._debug(R, results, mic);
          if (mode !== "mic" && R.ok) { this._say("Checking the output after the test\u2026", 0.97); if (R.quick) { const idle=this.d.isShowPlaying && !this.d.isShowPlaying(); [R.postClaim,R.idlePostProbe]=await Promise.all([idle?Promise.resolve(null):this._postMicClaim(),this._sampleRoute(1400)]); this._check(); this._checkQuickPost(R,engine0); } else { R.postClaim=await this._postMicClaim(); this._check(); this._checkPostClaim(R); } }
          if (mode !== "mic" && R.ok) { if (R.quick) this._commitQuick(R); else this._commitCap(R, mic); }
          R.debug = this._debug(R, results, mic);
          this._say("", 1); return R;
        }
        if (mode === "mic") { this._finishMic(R, results, mic); R.debug = this._debug(R, results, mic); return R; }
        let best;
        best = this._combine(results, agreeMs);
        Object.assign(R, best);
        R.ok = R.level !== "low" && R.offsetMs != null;
        R.tuneByEar = results.some((r) => r.tuneByEar); R.needBaseline = results.some((r) => r.needBaseline); R.needMicCal = R.needMicCal || results.some((r) => r.needMicCal);
        if (R.tuneByEar || R.needBaseline) { R.ok = false; R.level = "low"; R.offsetMs = null; R.applied = false; R.reasons = results.map((r) => r.reasons && r.reasons[0]).filter(Boolean).slice(0, 1).concat(R.reasons || []); }
        // ---- separate confidences: the beeps, the route, the microphone's delay
        const src = mode === "listen" ? "not used" : (best && best.lInSource) || (results[0] && results[0].lInSource) || "assumed";
        R.confidence = { signal: best.signalLevel || best.level, route: rt.changed ? "changed" : rt.verifiable ? "stable" : "unverified", mic: src };
        if (rt.changed) { R.ok = false; R.level = "low"; R.applied = false; R.routeChanged = true; R.reasons = rt.why.slice().concat(R.reasons || []); R.heldMs = R.offsetMs; R.offsetMs = null; }
        else if (R.ok) {
          const estimated = !(src === "measured" || src === "sim" || mode === "listen");
          if (R.level === "high" && (estimated || !rt.verifiable)) R.level = "ok";
          R.estimated = estimated || !rt.verifiable;
          if (mic && mic.processing) { if (R.level === "high") R.level = "ok"; R.estimated = true; R.reasons = (R.reasons || []).concat(["this phone kept voice processing on (" + AutoSync.settingsLine(mic.settings) + ")"]); }
          if (!rt.verifiable) R.reasons = (R.reasons || []).concat([this.d.platform==="ios"?"Safari latency readings cannot establish the physical playback route":"this browser does not report the output delay, so a change of audio route could not be ruled out"]);
        }
        if (R.ok && this.d.platform==="ios" && !this.d.simRoom && mode==="own" && !rt.verifiable) { R.noAutoApply=true; R.advisory=true; R.reasons=(R.reasons||[]).concat(["Safari own-chirp delay includes unknown microphone and recording-profile latency; no automatic timing change"]); }
        if (R.ok && !R.noAutoApply) {
          const bad = results.find((r) => r.recKind && r.recKind !== "worklet");
          if (bad && !(this.d.simRoom && this.d.simRoom.allowFallbackRecorder)) {
            R.ok = false; R.noAutoApply = true; R.heldMs = R.offsetMs; R.offsetMs = null; R.applied = false; R.level = "low";
            R.reasons.unshift("this browser can't time the microphone precisely (no AudioWorklet; the fallback recorder is not accurate enough), so I measured " + (R.measuredMs != null ? Math.round(R.measuredMs) + " ms" : "a delay") + " but changed nothing");
          }
        }
        R.debug = this._debug(R, results, mic);
        R.first = results[0] && { recPeak: results[0].recPeak, recSec: results[0].recSec, claimMsInRec: results[0].claimMsInRec };
        // ---- commit, last: microphone closed, route re-checked, not cancelled, same engine
        if (R.ok && !R.noAutoApply) {
          this._check();
          if (engine0 != null && this.d.getEngine && this.d.getEngine() !== engine0) {
            R.ok = false; R.level = "low"; R.heldMs = R.offsetMs; R.offsetMs = null; R.applied = false; R.reasons.unshift("the player switched sound engine during the test, so the result would be saved for the wrong one");
          } else {
            R.previousOffsetMs = this.d.getOffsetMs();
            const autoTotal = this.d.legacyRouteTrial && this.d.wap && mode === "own" && typeof this.d.applyVerified === "function" ? AutoSync.legacyVerifiedCandidate(results, rt, mic) : null;
            if (autoTotal) {
              const u = this.d.applyVerified(autoTotal.totalMs, { measuredMs: autoTotal.totalMs, preClaimMs: rt.before.med, postClaimMs: rt.after.med, diffMs: autoTotal.totalMs - rt.after.med });
              R.undo = typeof u === "function" ? u : null; R.applied = true; R.advisory = false; R.appliedTotalMs = autoTotal.totalMs; R.legacyAutoApplied = true;
              R.debug.appliedMs = null; R.debug.appliedTotalMs = autoTotal.totalMs;
              this._log("Firefox legacy Auto-sync: two clean acoustic totals " + autoTotal.readings.map(x=>x.toFixed(1)).join(" / ") + " ms; APPLIED " + autoTotal.totalMs + " ms as session verified total");
            } else if (R.legacyRouteTrial || (this.d.legacyRouteTrial && this.d.wap && mode === "own" && src === "measured" && !R.noCorrection && Number.isFinite(R.engineClaimMs) && R.engineClaimMs + R.measuredMs >= 0 && R.engineClaimMs + R.measuredMs <= 700)) {
              R.legacyRouteTrial = true;
              R.advisory = true; R.suggestedMs = R.offsetMs; R.applied = false; R.debug.appliedMs = null; R.debug.advisory = true;
              if (this.d.wap && Number.isFinite(R.engineClaimMs)) R.legacyTrialTotalMs = Math.round(R.engineClaimMs + R.measuredMs);
              this._log("Legacy calibration: agreeing measured residual " + R.offsetMs + " ms; explicit trial required (physical route unknown)");
            } else if (this.d.advisory) {   // 0.6.7: measure only. Never touch the timing or the per-speaker memory.
              R.advisory = true; R.suggestedMs = R.offsetMs; R.applied = false; R.debug.appliedMs = null; R.debug.advisory = true;
            } else {
              this._trace("offset-applied");
              this.d.setOffsetMs(R.offsetMs);
              R.applied = true;
              R.routeSig = AutoSync.routeSig(mic && mic.outLabels, rt.before.med);
              // 0.6.8: nothing is stored per output by Auto-sync (verified timing is session-only)
              R.debug.appliedMs = R.offsetMs;
            }
          }
        }
        this._say("", 1);
      } catch (e) {
        R.error = e && e.cancelled ? "cancelled" : String(e && e.name ? e.name + ": " + e.message : e);
        R.cancelReason=this.cancelReason; this._log("Auto-sync failed at "+(R.failureStage||"initial checks")+": "+(R.cancelReason||R.error));
        if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) { R.error = "mic-denied"; R.reasons.push("the microphone is blocked: allow it for this site, then try again"); }
        else if (e && e.name === "NotFoundError") { R.error = "no-mic"; R.reasons.push("no microphone found"); }
        else R.reasons.push(R.cancelReason||R.error);
      } finally {
        this._simMicOpen = false;
        try { if (devHandler) navigator.mediaDevices.removeEventListener("devicechange", devHandler); } catch (e) {}
        this._closeMic(mic);
        if (captureSession) setAudioSession("playback");
        this._mute(false);
        if (micHeld) { try { this.d.wap.holdForMic(false); } catch (e) {} }
        if (this._ce) { try { this._ce.pause(); } catch (e) {} this._ce = null; }
        if (this._ownCtx && this.ctx) { try { this.ctx.close(); } catch (e) {} this.ctx = null; this._ownCtx = false; }
        this.selectingMic = false; this.busy = false;
      }
      return R;
    }
    _trace(n) { try { if (this.d.trace) this.d.trace(n); } catch (e) {} }
    _closeMic(mic) { if (mic) mic.closing = true; this._trace("mic-closed"); stopMicStream(mic && mic.stream); }

    // Firefox has no capture timestamps here. A matched phone-speaker baseline and
    // two independently clean graph-clock loops can still establish a reversible total.
    // Keep weaker/uncertain measurements on the existing explicit trial path.
    // Diagnostic only: measured input latency (milliseconds, not getSettings().latency).
    // This is not yet validated against the Web Audio recorder's clock or physical output.
    static captureInputStats(stream) {
      try {
        const track = stream && stream.getAudioTracks && stream.getAudioTracks()[0], s = track && track.stats;
        if (!s || !Number.isFinite(s.latency) || !Number.isFinite(s.averageLatency)) return null;
        const out = {};
        for (const k of ["latency","averageLatency","minimumLatency","maximumLatency","totalFrames","deliveredFrames","totalFramesDuration","deliveredFramesDuration"]) {
          const v = s[k]; if (Number.isFinite(v)) out[k] = Math.round(v * 10) / 10;
        }
        return out;
      } catch (_) { return null; }
    }
    static legacyVerifiedCandidate(results, rt, mic) {
      if (!rt || !rt.verifiable || rt.changed || rt.trackLost || rt.eventsBefore || rt.eventsDuring || !mic || mic.processing || results.some(r=>r.error)) return null;
      const steady = p => p && p.n >= 5 && Number.isFinite(p.med) && Number.isFinite(p.max-p.min) && p.max-p.min <= 20;
      if (![rt.before,rt.open,rt.after].every(steady) || Math.abs(rt.before.med-rt.after.med)>20 || Math.abs(rt.before.med-rt.open.med)>20) return null;
      const good = results.filter(r => r.engine === "webaudio" && r.recKind === "worklet" && r.lInSource === "measured" && r.legacyBaselineOk && r.level !== "low" && r.score >= 4 && r.gaps === 0 && r.measure && r.measure.nBursts >= 7 && r.measure.trainZ >= 24 && Number.isFinite(r.measure.spreadMs) && r.measure.spreadMs <= 4 && Number.isFinite(r.loopMs) && Number.isFinite(r.lInMs) && Number.isFinite(r.latMedMs) && Math.abs(r.latMedMs-rt.before.med)<=20 && Number.isFinite(r.latMaxMs-r.latMinMs) && r.latMaxMs-r.latMinMs<=20)
        .map(r=>r.loopMs-r.lInMs).filter(v=>v>=0 && v<=700);
      let pair=null;
      for(let i=0;i<good.length;i++) for(let j=i+1;j<good.length;j++) {
        const d=Math.abs(good[i]-good[j]); if(!pair || d<pair.d) pair={a:good[i],b:good[j],d};
      }
      return pair && pair.d<=15 ? {totalMs:Math.round((pair.a+pair.b)/2),readings:[pair.a,pair.b]} : null;
    }

    // Two readings that agree (within 30 ms) are required.  Take the closest agreeing pair.
    _combine(results, agreeMs) {
      const good = results.filter((r) => r.level !== "low" && r.offsetMs != null && !r.error);
      const byScore = results.slice().sort((a, b) => (b.score || 0) - (a.score || 0))[0] || {};
      const fail = (reasons, extra) => Object.assign({}, byScore, { level: "low", offsetMs: null, applied: false, noCorrection: false, signalLevel: byScore.level, reasons }, extra || {});
      if (good.length < 2) {
        const why = results.map((r) => r.reasons && r.reasons[0]).filter(Boolean);
        return fail([good.length === 1 ? "only one clean reading (" + Math.round(good[0].measuredMs) + " ms): two that agree are needed" : (why[0] || "could not find the beeps")].concat(why.slice(0, 1)), good.length === 1 ? { partialMs: good[0].measuredMs } : {});
      }
      let pair = null;
      for (let i = 0; i < good.length; i++) for (let j = i + 1; j < good.length; j++) { const d = Math.abs(good[i].measuredMs - good[j].measuredMs); if (!pair || d < pair.d) pair = { a: good[i], b: good[j], d }; }
      if (pair.d > (agreeMs || AutoSync.AGREE_MS)) return fail(["the readings disagree (" + good.map((r) => Math.round(r.measuredMs)).join(", ") + " ms: a spread of " + Math.round(Math.max.apply(null, good.map((r) => r.measuredMs)) - Math.min.apply(null, good.map((r) => r.measuredMs))) + " ms): noise, movement or an unsteady Bluetooth link. Nothing was changed"], { spreadMs: Math.max.apply(null, good.map((r) => r.measuredMs)) - Math.min.apply(null, good.map((r) => r.measuredMs)), readings: good.map((r) => r.measuredMs) });
      const a = pair.a, b = pair.b, am = a.measuredMs, bm = b.measuredMs;
      const sigLvl = a.level === "high" && b.level === "high" ? "high" : "ok";
      // The +- shown is what the independent readings actually did, not what one run thought of itself.
      const unc = Math.max(a.uncMs || 0, Math.round(pair.d), 5);
      const dz = a.mode === "listen" ? 8 : (a.lInSource === "measured" || a.lInSource === "sim") ? 15 : 30;
      if ((a.noCorrection && b.noCorrection) || (Math.abs((am + bm) / 2) <= dz && pair.d <= AutoSync.AGREE_MS)) { a.noCorrection = b.noCorrection = true; }
      if (a.noCorrection && b.noCorrection) return Object.assign({}, a, { offsetMs: a.mode === "listen" ? Math.round((a.offsetMs + b.offsetMs) / 10) * 5 : 0, level: pair.d <= AutoSync.CLOSE_MS ? "high" : "ok", signalLevel: sigLvl, agreed: true, noCorrection: true, measuredMs: (am + bm) / 2, readings: [am, bm], spreadMs: pair.d, uncMs: unc });
      const close = pair.d <= AutoSync.CLOSE_MS, avg = (a.offsetMs + b.offsetMs) / 2;
      const out = Object.assign({}, a, { offsetMs: Math.round(avg / 5) * 5, level: close && sigLvl === "high" ? "high" : "ok", signalLevel: sigLvl, agreed: close, noCorrection: false, measuredMs: (am + bm) / 2, readings: [am, bm], spreadMs: pair.d, uncMs: unc });
      if (a.legacyRouteTrial || b.legacyRouteTrial) { out.legacyRouteTrial = true; out.level = "ok"; out.estimated = true; }
      if (!close) out.reasons = (out.reasons || []).concat(["the two readings differed by " + Math.round(pair.d) + " ms"]);
      return out;
    }

    // One-time microphone measurement: the phone plays the beeps through its OWN speaker (Bluetooth off), where the player's
    // output claim is accurate, so what is left over (mic arrival minus the claim) is the microphone path's delay.
    _finishMic(R, results, mic) {
      const good = results.filter((r) => r.level !== "low" && r.rawMs != null);
      R.mic = true;
      const fresh = R.freshClaim || this._freshSpeakerClaim(R.route && R.route.before);
      const claim = fresh && fresh.ms != null ? fresh.ms : null;   // 0.6.13: never the applied/held claim or a 20 s median (those can still be Bluetooth after you just turned it off)
      if (results.some((r) => r.error)) { R.error = results.find((r) => r.error).error; R.reasons.push(R.error); }
      if (R.route && R.route.changed) { R.reasons = R.route.why.slice(); R.routeChanged = true; return R; }
      if (claim != null && claim >= 130 && !(this.d.simRoom && this.d.simRoom.micAllowBt)) {
        R.reasons.unshift(this._btRefuse(claim, fresh && fresh.src));
        R.btOutput = true; this._log("Step 1 refused: current output reading " + Math.round(claim) + " ms (" + ((fresh && fresh.src) || "current reading") + ")"); return R;
      }
      if (good.some((r) => r.recKind && r.recKind !== "worklet")) { R.reasons.push("this browser can't time the microphone precisely (no AudioWorklet), so it can't be measured here"); return R; }
      if (good.length < 2) { R.reasons = results.map((r) => r.reasons && r.reasons[0]).filter(Boolean).slice(0, 2); R.reasons.unshift(good.length ? "only one clean reading: two that agree are needed" : "could not find the beeps"); return R; }
      let pair = null;
      for (let i = 0; i < good.length; i++) for (let j = i + 1; j < good.length; j++) { const d = Math.abs(good[i].rawMs - good[j].rawMs); if (!pair || d < pair.d) pair = { v: [good[i].rawMs, good[j].rawMs], d }; }
      if (pair.d > AutoSync.AGREE_MS) { R.reasons.push("the readings differed (" + good.map((r) => Math.round(r.rawMs)).join(", ") + " ms): too much background noise? turn the car radio down, quieter room, try again"); R.noisy = true; return R; }
      const ms = (pair.v[0] + pair.v[1]) / 2;
      if (ms < -20 || ms > 700) { R.reasons.push("the measurement (" + Math.round(ms) + " ms) is not plausible: try again"); return R; }
      R.micMs = Math.max(0, Math.round(ms)); R.ok = true; R.level = pair.d <= AutoSync.CLOSE_MS && !mic.processing ? "high" : "ok"; R.spreadMs = pair.d;
      if (mic.processing) R.reasons.push("this phone kept voice processing on (" + AutoSync.settingsLine(mic.settings) + "), so this reading is less reliable");
      if (R.micMs > 250) R.reasons.push("a microphone delay over 250 ms is unusual: it probably also contains the phone speaker's own output delay, so treat it as a baseline only");
      R.previousMicMs = (AutoSync.loadMicCal(mic.label, this.ctx && this.ctx.sampleRate) || {}).ms;
      AutoSync.saveMicCal(R.micMs, mic.label, this.ctx && this.ctx.sampleRate, { claimMs: claim, settings: AutoSync.settingsLine(mic.settings), processing: !!mic.processing, sig: AutoSync.micSig(mic.settings, this.ctx && this.ctx.sampleRate, good[0].engine, good[0].recKind) });
      return R;
    }
    // One-time, per phone: the same capture-timestamp loop on the phone's OWN speaker (Bluetooth off).  Saved with the strict capture setup, reused for every
    // Bluetooth / car measurement afterwards.  Also saves the 0.6.10 graph-clock microphone delay when that reading was clean (fallback for browsers
    // without capture timestamps).
    _finishCapBase(R, results, mic) {
      R.mic = true; R.capFlow = true;
      const rate = this.ctx && this.ctx.sampleRate;
      if (results.some((r) => r.error)) { R.error = results.find((r) => r.error).error; R.reasons.push(R.error); }
      if (R.route && R.route.changed) { R.reasons = R.route.why.slice(); R.routeChanged = true; return R; }
      const pre = R.preClaim;
      const fresh = R.freshClaim || this._freshSpeakerClaim(R.route && R.route.before);
      if (fresh && fresh.ms >= 130 && !(this.d.simRoom && this.d.simRoom.micAllowBt)) {
        R.reasons.unshift(this._btRefuse(fresh.ms, fresh.src));
        R.btOutput = true; this._log("Step 1 refused: current output reading " + Math.round(fresh.ms) + " ms (" + fresh.src + ")"); return R;
      }
      const readings = results.filter((r) => r.capLoopMs != null && r.capBursts != null).map((r) => ({ signal: r.signal, loopMs: r.capLoopMs, nBursts: r.capBursts, graphLoopMs: r.graphLoopMs }));
      const q = XL.pickCapturePair(readings, this._needTwoSignals());
      if (!q.pair) { R.reasons = results.map((r) => r.reasons && r.reasons[0]).filter(Boolean).slice(0, 2); R.reasons.unshift(q.good.length ? "two readings from two different signals are needed" : "could not hear the beeps clearly (too much background noise? turn the car radio down)"); R.noisy = true; return R; }
      if (q.pair.d > XL.CAP_LIMITS.agreeMs) { R.reasons.push("the readings differed (" + q.good.map((r) => Math.round(r.loopMs)).join(", ") + " ms): quieter room, phone near its speaker, try again"); return R; }
      const loop = (q.pair.a.loopMs + q.pair.b.loopMs) / 2;
      if (loop > XL.CAP_LIMITS.baseMaxLoopMs || loop < 0) { R.reasons.push("the measurement (" + Math.round(loop) + " ms) is too long for the phone's own speaker: is Bluetooth really off? Try again"); return R; }
      const gl = q.pair.a.graphLoopMs != null && q.pair.b.graphLoopMs != null ? (q.pair.a.graphLoopMs + q.pair.b.graphLoopMs) / 2 : null;
      const base = { loopMs: Math.round(loop * 10) / 10, claimMs: pre ? pre.ms : null, claimSrc: pre ? pre.src : null, graphLoopMs: gl == null ? null : Math.round(gl * 10) / 10, signals: [q.pair.a.signal, q.pair.b.signal], spreadMs: Math.round(q.pair.d * 10) / 10,
        label: mic.label || "", rate: rate || 0, settings: AutoSync.settingsLine(mic.settings), processing: !!mic.processing, sig: AutoSync.micSig(mic.settings, rate, "webaudio", "any") };
      R.capBase = base; R.previousCapBase = AutoSync.loadCapBase(mic.label, rate); AutoSync.saveCapBase(base);
      R.ok = true; R.level = q.pair.d <= XL.CAP_LIMITS.closeMs && !mic.processing && pre ? "high" : "ok"; R.spreadMs = q.pair.d; R.baseLoopMs = base.loopMs;
      if (!pre) R.reasons.push("the speaker's own claim could not be read before the mic opened (start listening first for a better baseline)");
      if (mic.processing) R.reasons.push("this phone kept voice processing on (" + AutoSync.settingsLine(mic.settings) + "), so this reading is less reliable");
      // the 0.6.10 graph-clock microphone delay, as the fallback baseline for browsers without capture timestamps
      try {
        const L = { mic: true, route: R.route, reasons: [], attempts: [] };
        if (results.some((r) => r.rawMs != null) && results.every((r) => r.recKind === "worklet")) { this._finishMic(L, results.map((r) => Object.assign({}, r, { level: r.rawMs != null ? "high" : "low", recKind: "worklet" })), mic); if (L.ok) R.micMs = L.micMs; }
      } catch (e) {}
      this._log("Auto-sync speaker baseline saved: capture loop " + base.loopMs + " ms (" + base.signals.join(" + ") + ", spread " + base.spreadMs + " ms); the phone speaker's own claim before the mic " + (pre ? Math.round(pre.ms) + " ms (" + pre.src + ")" : "unknown") + "; graph-clock loop " + (base.graphLoopMs == null ? "n/a" : base.graphLoopMs + " ms"));
      return R;
    }
    // Bluetooth / car: loop - speaker baseline loop = what the link adds; + the speaker's own claim = the total; compared with the claim from normal playback.
    // Absolute capture-time estimate, explicitly experimental. Never reads or
    // subtracts a saved speaker/microphone baseline; no guessed input offset.
    static quickCaptureDecision(results, rt, mic) {
      const fail = why => ({ok:false,level:"low",action:"none",reasons:[why]});
      if (!rt || !rt.verifiable || rt.changed || rt.trackLost || rt.eventsBefore || rt.eventsDuring) return fail("Audio device changed or its route could not be checked.");
      if (!mic || mic.processing || results.some(r=>r.error)) return fail("Microphone processing or a recording error prevents reliable Quick Auto-sync.");
      // The capture detector has already rejected ambiguous trains and delay
      // steps. Automatic application still requires two strong signals.
      // A weaker signal qualifies only for a trial, with 8/8 bursts and a strong corroborator.
      const expected=r=>r.capExpected===5?5:8, complete=r=>r.capBursts===expected(r);
      // A low energy SNR can coexist with a strong matched-filter peak.
      // Permit a fully corroborated short train as a reversible trial only;
      // never auto-apply on this evidence.
      const matchedWeak=r=>r.capExpected===5&&complete(r)&&r.capSnrDb>=0&&r.measure?.ok===true&&
        Number.isFinite(r.measure.trainZ)&&r.measure.trainZ>=24&&
        Array.isArray(r.measure.bursts)&&r.measure.bursts.length===5&&r.measure.bursts.every(b=>Number.isFinite(b.z)&&b.z>=12)&&
        Number.isFinite(r.burstSpreadMs)&&r.burstSpreadMs<=5&&
        !r.measure.ambiguous&&!r.measure.delayStep&&
        (!Number.isFinite(r.measure.rivalRatio)||r.measure.rivalRatio<0.4);
      const eligible = r => r.capTs && r.capTs.available && Number.isFinite(r.capTs.maxJumpMs) && r.capTs.maxJumpMs <= 20 && r.capBursts >= expected(r)-1 && Number.isFinite(r.capSnrDb) && (r.capSnrDb >= 10 || (r.capSnrDb >= 6 && complete(r)) || matchedWeak(r)) && Number.isFinite(r.capLoopMs) && r.capLoopMs > 0 && r.capLoopMs <= XL.CAP_LIMITS.maxTotalMs && (r.signal === "sweep400" || r.signal === "noise500");
      const good=results.filter(eligible);
      const describe=()=>results.map(r=>(r.signal||"?")+": "+(Number.isFinite(r.capLoopMs)?r.capLoopMs.toFixed(1)+" ms, "+r.capBursts+"/"+expected(r)+", SNR "+(Number.isFinite(r.capSnrDb)?r.capSnrDb.toFixed(1):"?")+" dB, timestamp jump "+(r.capTs&&Number.isFinite(r.capTs.maxJumpMs)?r.capTs.maxJumpMs.toFixed(1):"?")+" ms, matched Z "+(Number.isFinite(r.measure?.trainZ)?r.measure.trainZ.toFixed(1):"?"):(r.capTs&&r.capTs.why)||"not detected")).join("; ");
      if (good.length>=2 && Math.max(...good.map(r=>r.capLoopMs))-Math.min(...good.map(r=>r.capLoopMs))>XL.CAP_LIMITS.agreeMs) return fail("Quick Auto-sync detected inconsistent delays across attempts: "+describe());
      let pair=null;
      for (let i=0;i<good.length;i++) for (let j=i+1;j<good.length;j++) {
        const x=good[i],y=good[j], d=Math.abs(x.capLoopMs-y.capLoopMs), weak=x.capSnrDb<10||y.capSnrDb<10;
        const fullStrong=!weak && complete(x) && complete(y);
        // Match the proven two-step tolerance for two complete, strong trains.
        // Partial or weaker trains still need the tighter agreement.
        if (x.signal===y.signal || d>(fullStrong ? XL.CAP_LIMITS.agreeMs : XL.CAP_LIMITS.closeMs) || (x.capSnrDb<10 && y.capSnrDb<10)) continue;
        if (!pair || (pair.weak&&!weak) || (pair.weak===weak&&d<pair.d)) pair={x,y,d,weak};
      }
      if (!pair) return fail("Quick Auto-sync could not find a qualified two-signal pair (10 ms for two strong complete trains; otherwise 5 ms, signal quality and timestamp continuity): "+describe());
      const loop=(pair.x.capLoopMs+pair.y.capLoopMs)/2;
      return {ok:true,level:"ok",action:pair.weak?"trial":"apply",weak:pair.weak,reasons:pair.weak?["One signal had low energy SNR but all its bursts matched and the other signal corroborated it; confirm by ear."]:[],loopMs:loop,totalMs:loop,applyTotalMs:Math.round(loop),spreadMs:pair.d,signals:[pair.x.signal,pair.y.signal],fullStrong:!pair.weak && complete(pair.x) && complete(pair.y),fullPair:complete(pair.x)&&complete(pair.y),shortPair:pair.x.capExpected===5&&pair.y.capExpected===5,probeMedians:[pair.x.latMedMs,pair.y.latMedMs]};
    }
    _finishQuick(R, results, mic) {
      const dec=AutoSync.quickCaptureDecision(results,R.route,mic);
      R.capDecision=dec; R.ok=dec.ok; R.level=dec.level; R.reasons=dec.reasons; R.measuredMs=dec.totalMs; R.spreadMs=dec.spreadMs;
      if (R.preClaim && Number.isFinite(R.preClaim.ms)) { dec.preClaimMs=R.preClaim.ms; dec.claimDiffMs=dec.totalMs == null ? null : dec.totalMs-dec.preClaimMs; }
      this._log("Quick Auto-sync (absolute capture, NO baseline): "+(dec.ok ? dec.applyTotalMs+" ms, spread "+dec.spreadMs.toFixed(1)+" ms; checking output" : dec.reasons.join("; ")));
    }
    // Field pattern: a steady ~100 ms browser reading collapses during capture
    // to a steady low value, despite two complete acoustic trains around 740 ms.
    // This is evidence of a bad estimate, NOT proof of the physical route.
    // Keep the exception narrow, session-only and undoable. Anything else
    // (including a high-to-low Bluetooth claim) follows the explicit trial path.
    static quickClaimCollapse(R) {
      const rt=R.route||{}, dec=R.capDecision||{}, pre=R.preClaim||{}, post=R.postClaim||{};
      const steady=p=>p && p.n>=5 && Number.isFinite(p.med) && Number.isFinite(p.max-p.min) && p.max-p.min<=30;
      const low=v=>Number.isFinite(v)&&v>=-10&&v<=20;
      return !!(rt.verifiable && !rt.changed && !rt.trackLost && !rt.eventsBefore && !rt.eventsDuring &&
        dec.fullStrong && !dec.weak && Number.isFinite(dec.spreadMs) && dec.spreadMs<=XL.CAP_LIMITS.agreeMs &&
        steady(rt.before) && steady(rt.open) && steady(rt.after) &&
        rt.before.med>=60 && rt.before.med<=150 && Math.abs(rt.open.med-rt.before.med)<=30 &&
        pre.stable===true && Number.isFinite(pre.ms) && Math.abs(pre.ms-rt.before.med)<=30 &&
        Array.isArray(dec.probeMedians) && dec.probeMedians.length===2 && dec.probeMedians.every(low) &&
        low(rt.after.med) && low(post.ms) && Math.abs(rt.after.med-post.ms)<=20 &&
        Number.isFinite(dec.totalMs) && dec.totalMs>=rt.before.med+100 && dec.totalMs<=XL.CAP_LIMITS.maxTotalMs);
    }
    _checkQuickPost(R, engine0) {
      const rt=R.route, dec=R.capDecision, pc=R.postClaim;
      dec.postClaimMs=pc && Number.isFinite(pc.ms) ? pc.ms : null;
      const fail=why=>{R.ok=false;R.level="low";R.outputChanged=true;R.reasons.unshift(why);this._log("Quick Auto-sync not applied: "+why);};
      if (rt.changed || rt.trackLost || rt.eventsBefore || rt.eventsDuring || (this.d.getEngine && this.d.getEngine()!==engine0) || (this.d.isListening && !this.d.isListening())) return fail("Audio session or device changed; run Quick Auto-sync again.");
      const steady=p=>p && p.n>=5 && Number.isFinite(p.med) && Number.isFinite(p.max-p.min) && p.max-p.min<=30;
      // A missing playback claim is normal while FPP is idle. A late direct
      // probe can confirm a close automatic estimate. A large discrepancy
      // requires two complete strong acoustic trains and stable route probes
      // throughout. This is an estimated session total, not proof of the
      // physical output or playback sync.
      const idle=R.idlePostProbe;
      const idleClose=!pc && this.d.isShowPlaying && !this.d.isShowPlaying() && steady(idle) &&
        steady(rt.after) && Math.abs(idle.med-rt.after.med)<=20;
      const compare=pc && Number.isFinite(pc.ms) ? pc.ms : idleClose ? idle.med : null;
      const w=this.d.wap;
      // Steady high claims also have timestamp jitter. A strong shared
      // acoustic measurement plus consistent probe medians can confirm
      // close timing, or offer an explicit trial, without assuming a route.
      const boundedHigh=p=>p&&p.n>=5&&Number.isFinite(p.med)&&p.med>=90&&Number.isFinite(p.max-p.min)&&p.max-p.min<=80;
      const highLate=boundedHigh(idle)&&idle.n>=15&&Number.isFinite(idle.centralRange)&&idle.centralRange<=30&&Number.isFinite(idle.halfDelta)&&idle.halfDelta<=10;
      const idleShow=!!(this.d.isShowPlaying&&!this.d.isShowPlaying());
      const highCompare=pc&&Number.isFinite(pc.ms)?pc.ms:idleShow?idle?.med:null;
      const highValues=[rt.before?.med,rt.open?.med,rt.after?.med,idle?.med,highCompare].concat(dec.probeMedians||[]);
      const highStable=rt.verifiable&&(dec.fullStrong&&!dec.weak||dec.shortPair&&dec.fullPair&&dec.weak&&!dec.fullStrong&&dec.spreadMs<=XL.CAP_LIMITS.closeMs)&&dec.spreadMs<=XL.CAP_LIMITS.agreeMs&&w&&w.mode==="automatic"&&!w._lock&&typeof this.d.getOffsetMs==="function"&&this.d.getOffsetMs()===0&&
        boundedHigh(rt.before)&&boundedHigh(rt.open)&&boundedHigh(rt.after)&&highLate&&highValues.length===7&&highValues.every(v=>Number.isFinite(v)&&v>=90)&&Math.max(...highValues)-Math.min(...highValues)<=20;
      if(highStable&&!dec.weak&&highValues.every(v=>Math.abs(v-dec.totalMs)<=10)){
        dec.action="confirmed";dec.compareClaimMs=highCompare;dec.claimDiffMs=dec.totalMs-highCompare;
        R.quickNoAdjustment=true;R.idleVerifiedClose=!pc;return;
      }
      // Preserve working automatic timing when a high claim and acoustic
      // estimate are not quite identical. Never silently change a near
      // match: absolute capture timing still has an unknown input bias.
      if(highStable&&Math.abs(highCompare-dec.totalMs)<=40){
        R.trialTotalMs=dec.applyTotalMs;R.routeUncertain=true;R.quickNearTrial=true;
        return fail("Stable browser estimate and acoustic timing differ by "+Math.round(dec.totalMs-highCompare)+" ms; try only if the lights are not already synchronized.");
      }
      // Weak pairs must not be silently discarded merely because FPP is idle.
      const weakValues=[rt.before?.med,rt.open?.med,rt.after?.med,idle?.med].concat(dec.probeMedians||[]);
      if(idleShow&&!pc&&rt.verifiable&&dec.weak&&!dec.fullStrong&&dec.shortPair&&dec.fullPair&&dec.spreadMs<=XL.CAP_LIMITS.closeMs&&w&&w.mode==="automatic"&&!w._lock&&typeof this.d.getOffsetMs==="function"&&this.d.getOffsetMs()===0&&steady(rt.before)&&steady(rt.open)&&steady(rt.after)&&steady(idle)&&weakValues.length===6&&weakValues.every(Number.isFinite)&&Math.max(...weakValues)-Math.min(...weakValues)<=20){
        R.quickWeakTrial=true;R.trialTotalMs=dec.applyTotalMs;R.advisory=true;return;
      }
      const close=!dec.weak && w && w.mode==="automatic" && !w._lock &&
        typeof this.d.getOffsetMs==="function" && this.d.getOffsetMs()===0 &&
        steady(rt.before) && steady(rt.open) && steady(rt.after) &&
        [rt.before.med,rt.open.med,rt.after.med,compare].every(v=>Number.isFinite(v)&&Math.abs(v-dec.totalMs)<=10) &&
        (!pc || Math.abs(pc.ms-rt.after.med)<=10) &&
        Array.isArray(dec.probeMedians) && dec.probeMedians.length===2 &&
        dec.probeMedians.every(v=>Number.isFinite(v)&&Math.abs(v-dec.totalMs)<=10);
      if (close && (pc || idleClose)) {
        dec.action="confirmed"; dec.compareClaimMs=compare; dec.claimDiffMs=dec.totalMs-compare;
        dec.postClaimMs=pc ? pc.ms : null; R.quickNoAdjustment=true; R.idleVerifiedClose=!!idleClose;
        this._log("Quick Auto-sync: acoustic estimate "+Math.round(dec.totalMs)+" ms agrees with "+(idleClose?"idle output probe":"fresh playback claim")+" "+Math.round(compare)+" ms; automatic timing unchanged.");
        return;
      }
      if (!pc || !Number.isFinite(pc.ms)) {
        const probes=[rt.before?.med,rt.open?.med,rt.after?.med,idle?.med].concat(dec.probeMedians||[]);
        // Record every gate: a missing playback claim alone does not explain
        // why a valid acoustic pair was not accepted while the show was idle.
        const idleGates={
          showIdle:!!(this.d.isShowPlaying && !this.d.isShowPlaying()),
          lateProbe:!!idleClose, routeVerifiable:!!rt.verifiable,
          automatic:!!(w && w.mode==="automatic"), unlocked:!!(w && !w._lock),
          zeroOffset:typeof this.d.getOffsetMs==="function" && this.d.getOffsetMs()===0,
          strongPair:!!(dec.fullStrong && !dec.weak && Number.isFinite(dec.spreadMs) && dec.spreadMs<=XL.CAP_LIMITS.agreeMs),
          steadyBefore:!!steady(rt.before), steadyOpen:!!steady(rt.open), steadyAfter:!!steady(rt.after),
          probesAgree:probes.length===6 && probes.every(v=>Number.isFinite(v)&&v>=-20&&v<=1500) && Math.max(...probes)-Math.min(...probes)<=20,
          substantialCorrection:Number.isFinite(dec.totalMs) && dec.totalMs>=Math.max(...probes)+100 && dec.totalMs<=XL.CAP_LIMITS.maxTotalMs
        };
        R.idleGates=idleGates;
        const failed=Object.keys(idleGates).filter(k=>!idleGates[k]);
        // Reuse the longer-probe corroboration from active playback when
        // idle. Acoustic quality and route/session gates remain mandatory.
        const low=v=>Number.isFinite(v)&&v>=-20&&v<=30;
        const bounded=p=>p&&p.n>=5&&low(p.med)&&Number.isFinite(p.max-p.min)&&p.max-p.min<=80;
        const lateRobust=!!(idle&&idle.n>=15&&bounded(idle)&&Number.isFinite(idle.centralRange)&&idle.centralRange<=30&&Number.isFinite(idle.halfDelta)&&idle.halfDelta<=10);
        const lowAfter=[rt.after?.med,idle?.med].concat(dec.probeMedians||[]);
        const stableLowAfter=lateRobust&&bounded(rt.after)&&lowAfter.length===4&&lowAfter.every(low)&&Math.max(...lowAfter)-Math.min(...lowAfter)<=20;
        const common=idleGates.showIdle&&idleGates.routeVerifiable&&idleGates.automatic&&idleGates.unlocked&&idleGates.zeroOffset&&idleGates.strongPair&&stableLowAfter&&Number.isFinite(dec.totalMs)&&dec.totalMs>=Math.max(...lowAfter)+100&&dec.totalMs<=XL.CAP_LIMITS.maxTotalMs;
        const lowThroughout=common&&bounded(rt.before)&&bounded(rt.open)&&probes.every(low)&&Math.max(...probes)-Math.min(...probes)<=20&&idleGates.substantialCorrection;
        // A near-correct high claim followed by a low claim is corroborated
        // by the acoustic estimate itself. Unlike the ~100 ms car case,
        // require agreement with the initial high probe before auto applying.
        const closeHigh=common&&steady(rt.before)&&steady(rt.open)&&rt.before.med>=90&&
          Math.abs(rt.open.med-rt.before.med)<=30&&Math.abs(dec.totalMs-rt.before.med)<=30&&Math.abs(dec.totalMs-rt.open.med)<=30;
        R.idleRecoveryGates={lateRobust,stableLowAfter,common:!!common,lowThroughout:!!lowThroughout,closeHigh:!!closeHigh};
        const idleEstimate=failed.length===0||lowThroughout||closeHigh;
        this._log("Quick idle checks: "+JSON.stringify({gates:idleGates,recovery:R.idleRecoveryGates,late:idle||null,before:rt.before,open:rt.open,after:rt.after,probeMedians:dec.probeMedians}));
        if (idleEstimate) {
          if (closeHigh) R.quickClaimCollapsed=true;
          if (lowThroughout) R.quickJitterAccepted=true;
          R.quickIdleAppliedEstimate=true; dec.compareClaimMs=idle.med; dec.claimDiffMs=dec.totalMs-idle.med;
          R.reasons.push("Two strong complete signals agree, direct output readings are stable and no device change was reported. Estimated session timing; check against the lights when playback starts.");
          this._log("Quick Auto-sync: idle output probe "+Math.round(idle.med)+" ms; acoustic estimate "+dec.applyTotalMs+" ms; no show playback samples, physical route not proven.");
          return;
        }
        // No automatic correction on an uncorroborated transition. Allow
        // a reversible user trial only if the acoustic pair is complete,
        // post-capture route probes are bounded and agree, and no actual
        // route/session change was reported.
        if (idleGates.showIdle&&idleGates.routeVerifiable&&idleGates.strongPair&&bounded(rt.after)&&bounded(idle)&&idle.n>=15&&Math.abs(idle.med-rt.after.med)<=20&&lowAfter.length===4&&lowAfter.every(low)&&Math.max(...lowAfter)-Math.min(...lowAfter)<=20&&Number.isFinite(dec.totalMs)&&dec.totalMs>=Math.max(...lowAfter)+100&&dec.totalMs<=XL.CAP_LIMITS.maxTotalMs&&idleGates.automatic&&idleGates.unlocked&&idleGates.zeroOffset&&steady(rt.before)&&steady(rt.open)) {
          R.trialTotalMs=dec.applyTotalMs; R.routeUncertain=true; R.quickIdleTrial=true;
          return fail("Browser readings conflict while the show is idle. Try the measured timing only if still connected to the same speaker.");
        }
        return fail("No fresh playback latency; idle estimate checks failed: "+failed.join(", ")+". Start the show and run Quick Auto-sync again.");
      }
      // Only for the known low-claim/high-acoustic-delay pattern: an isolated
      // noisy short window must not veto a repeatable acoustic measurement.
      // Require a longer independent post probe, bounded raw range, stable
      // central samples and agreement across time and all route medians.
      // Never apply this exception to a reported route/engine/track change.
      const low=v=>Number.isFinite(v)&&v>=-20&&v<=30;
      const bounded=p=>p&&p.n>=5&&low(p.med)&&Number.isFinite(p.max-p.min)&&p.max-p.min<=80;
      const lateRobust=idle&&idle.n>=15&&bounded(idle)&&Number.isFinite(idle.centralRange)&&idle.centralRange<=30&&Number.isFinite(idle.halfDelta)&&idle.halfDelta<=10;
      const medians=[rt.before?.med,rt.open?.med,rt.after?.med,idle?.med,pc.ms].concat(dec.probeMedians||[]);
      const jitterGates={
        fullStrong:!!(dec.fullStrong&&!dec.weak&&Number.isFinite(dec.spreadMs)&&dec.spreadMs<=XL.CAP_LIMITS.agreeMs),
        route:!!rt.verifiable, automatic:!!(w&&w.mode==="automatic"&&!w._lock),
        zeroOffset:typeof this.d.getOffsetMs==="function"&&this.d.getOffsetMs()===0,
        boundedShort:!!(bounded(rt.before)&&bounded(rt.open)&&bounded(rt.after)),
        lateRobust:!!lateRobust,
        lowAgreement:medians.length===7&&medians.every(low)&&Math.max(...medians)-Math.min(...medians)<=20,
        substantialCorrection:Number.isFinite(dec.totalMs)&&dec.totalMs>=Math.max(...medians)+100&&dec.totalMs<=XL.CAP_LIMITS.maxTotalMs
      };
      R.quickJitterGates=jitterGates;
      if (!steady(rt.before) || !steady(rt.after) || Math.abs(pc.ms-rt.after.med)>40) {
        if (Object.values(jitterGates).every(Boolean)) {
          R.quickJitterAccepted=true; dec.compareClaimMs=pc.ms; dec.claimDiffMs=dec.totalMs-pc.ms;
          this._log("Quick Auto-sync: short browser probe jitter corroborated by a stable longer low-claim probe; estimated session total "+dec.applyTotalMs+" ms, physical route not proven.");
          return;
        }
        // Strong acoustic estimates remain usable as an explicit trial if
        // the median readings agree but the browser jitter is not resolved.
        if (rt.verifiable&&dec.fullStrong&&!dec.weak&&steady(rt.before)&&bounded(rt.after)&&
            low(rt.before.med)&&low(rt.after.med)&&low(pc.ms)&&Math.abs(rt.before.med-rt.after.med)<=20&&Math.abs(pc.ms-rt.after.med)<=20&&
            bounded(idle)&&Math.abs(idle.med-rt.after.med)<=20&&Number.isFinite(dec.totalMs)&&dec.totalMs>=Math.max(rt.before.med,rt.after.med,pc.ms,idle.med)+100) {
          R.trialTotalMs=dec.applyTotalMs; R.routeUncertain=true;
          return fail("Browser output readings remain noisy. Try the measured timing only if still connected to the same speaker.");
        }
        return fail("Could not verify stable output readings after calibration; jitter checks failed: "+Object.keys(jitterGates).filter(k=>!jitterGates[k]).join(", ")+".");
      }
      dec.postClaimMs=pc.ms;
      if (Math.abs(rt.before.med-rt.after.med)>40 || (Number.isFinite(dec.preClaimMs) && Math.abs(dec.preClaimMs-pc.ms)>40)) {
        if (AutoSync.quickClaimCollapse(R)) {
          R.quickClaimCollapsed=true;
          R.reasons.push("Chrome's latency claim collapsed during capture; two complete strong acoustic signals agreed, and no device change was reported. Estimated timing applied for this session; confirm by ear.");
          this._log("Quick Auto-sync: accepted narrow Chrome claim-collapse pattern ("+Math.round(rt.before.med)+" -> "+Math.round(pc.ms)+" ms); acoustic total "+dec.applyTotalMs+" ms; physical route not proven.");
          return;
        }
        R.trialTotalMs=dec.applyTotalMs; R.routeUncertain=true;
        return fail("Browser output readings disagree; physical output is uncertain. Try the estimated timing only if still connected to the same speaker.");
      }
    }
    _commitQuick(R) {
      const dec=R.capDecision;
      if (R.quickNoAdjustment) { R.confirmed=true; R.noChange=true; R.applied=false; return; }
      if (dec.weak) { R.quickWeakTrial=true; R.trialTotalMs=dec.applyTotalMs; R.advisory=true; this._log("Quick Auto-sync: weaker but corroborated capture; offer reversible trial "+R.trialTotalMs+" ms (nothing applied)"); return; }
      if (typeof this.d.applyVerified !== "function") { R.advisory=true; return; }
      const u=this.d.applyVerified(dec.applyTotalMs,{measuredMs:dec.totalMs,preClaimMs:dec.preClaimMs,postClaimMs:dec.postClaimMs,diffMs:dec.claimDiffMs});
      R.undo=typeof u==="function"?u:null; R.applied=true; R.appliedTotalMs=dec.applyTotalMs;
      this._log("Quick Auto-sync APPLIED estimated total "+dec.applyTotalMs+" ms (no baseline; session only; confirm by ear)");
    }
    _finishCapOwn(R, results, mic) {
      R.capFlow = true; const rate = this.ctx && this.ctx.sampleRate, rt = R.route || {};
      if (results.some((r) => r.error)) { R.error = results.find((r) => r.error).error; R.reasons.push(R.error); return R; }
      if (rt.changed) { R.ok = false; R.routeChanged = true; R.reasons = rt.why.slice(); return R; }
      const stAny = AutoSync.loadCapBase(mic.label, rate), sig = AutoSync.micSig(mic.settings, rate, "webaudio", "any"), base = stAny && stAny.sig === sig ? stAny : null;
      if (stAny && !base) R.reasons.push("the saved speaker baseline was measured with a different capture setup (" + (stAny.sig || "unknown") + ", now " + sig + "): do the speaker step again");
      const readings = results.filter((r) => r.capLoopMs != null && r.capBursts != null).map((r) => ({ signal: r.signal, loopMs: r.capLoopMs, nBursts: r.capBursts, graphLoopMs: r.graphLoopMs }));
      const dec = XL.decideCapture({ readings, base, preClaim: R.preClaim, needTwoSignals: this._needTwoSignals(), callShiftMs: rt.callShiftMs });
      R.capDecision = dec; R.ok = dec.ok; R.level = dec.level; R.needBaseline = dec.needBaseline; R.baseUsed = base;
      R.reasons = (dec.ok ? [] : R.reasons).concat(dec.reasons);
      if (!dec.ok) { if (!dec.needBaseline && !R.reasons.length) R.reasons.push(results.map((r) => r.reasons && r.reasons[0]).filter(Boolean)[0] || "no clean reading"); return R; }
      R.measuredMs = dec.totalMs; R.differentialMs = dec.differentialMs; R.action = dec.action; R.spreadMs = dec.spreadMs; R.readings = [dec.loopMs]; R.uncMs = Math.max(5, Math.round(dec.spreadMs));
      if (mic.processing) { R.reasons.push("this phone kept voice processing on (" + AutoSync.settingsLine(mic.settings) + ")"); if (R.level === "high") R.level = "ok"; }
      return R;
    }
    // The commit, last: microphone closed, route re-checked.  "confirmed" changes nothing; "apply" makes the measured total the verified total of the route.
    // 0.6.12 (review): after the microphone closed, wait for the claim to settle (the player distrusts reads for 3 s), then read it fresh.
    async _postMicClaim() {
      const w = this.d.wap; if (!w || typeof w.freshClaim !== "function") return null;
      const t0 = Date.now(), wait = (this.d.postMicWaitMs != null ? this.d.postMicWaitMs : this.d.quick ? 0 : 5500);
      while (Date.now() - t0 < wait + 4000) {
        if (this.aborted) return null;
        await new Promise((r) => setTimeout(r, 250));
        const f = w.freshClaim(3000); if (f && (Date.now() - t0 >= wait || f.low)) return Object.assign({ waitedMs: Date.now() - t0 }, f);
      }
      return null;
    }
    // Compare the post-mic claim with the measured route and with the pre-mic claim.  A changed output is never applied silently.
    _checkPostClaim(R) {
      const dec = R.capDecision, pc = R.postClaim; if (!dec) return;
      dec.postClaimMs = pc ? pc.ms : null;
      const rt = R.route || {};
      if (rt.eventsBefore || rt.eventsDuring || rt.trackLost || rt.changed) { R.ok = false; R.outputChanged = true; R.level = "low"; R.reasons.unshift("Audio device changed during calibration; repeat Step 2."); return; }
      // A browser-only discrepancy is not proof of a physical route change.
      // Offer a manual, reversible trial ONLY when two independent acoustic
      // measurements agree closely and the current post-mic readings agree.
      const trial = () => {
        const steady = p => p && p.n >= 8 && Number.isFinite(p.med) && Number.isFinite(p.max - p.min) && p.max - p.min <= 20;
        if (R.level === "high" && dec.baseClaimKnown && R.baseUsed && Number.isFinite(R.baseUsed.claimMs) && !R.baseUsed.processing && dec.signals && new Set(dec.signals).size >= 2 && Number.isFinite(dec.totalMs) && dec.totalMs >= 0 && dec.totalMs <= XL.CAP_LIMITS.maxTotalMs && dec.spreadMs <= XL.CAP_LIMITS.closeMs && !(dec.crossCheck && dec.crossCheck.consistent === false) && steady(rt.before) && steady(rt.after) && pc && Number.isFinite(pc.ms) && Math.abs(pc.ms - rt.after.med) <= 40) {
          R.trialTotalMs = Math.round(dec.totalMs);
          R.routeUncertain = true;
          this._log("Acoustic timing candidate " + R.trialTotalMs + " ms; Chrome readings disagree. Nothing applied; offer explicit listening trial.");
        }
      };
      // A stale-history exception needs a fresh post-mic claim AND the immediate
      // post-mic probe to agree with the current pre-mic probe. Do not relax the guard.
      if (R.preClaim && R.preClaim.historicalMs != null && (!pc || !rt.after || !Number.isFinite(rt.after.med) || !Number.isFinite(rt.after.max - rt.after.min) || rt.after.n < 8 || rt.after.max - rt.after.min > 20 || Math.abs(rt.after.med - dec.preClaimMs) > 40 || !Number.isFinite(pc.ms))) { trial(); R.ok = false; R.outputChanged = true; R.level = "low"; R.reasons.unshift(R.routeUncertain ? "Chrome latency readings disagree; physical output not verified." : "Current output could not be verified after calibration; repeat Step 2."); return; }
      if (!pc) { R.reasons.push("no fresh Chrome reading after the microphone closed"); return; }
      // Compare actual claims, not a guessed physical output class.
      const why = dec.preClaimMs != null && Math.abs(pc.ms - dec.preClaimMs) > 40 ? "Chrome's reading changed from " + Math.round(dec.preClaimMs) + " ms before the test to " + Math.round(pc.ms) + " ms after it" : null;
      if (why) { trial(); R.ok = false; R.outputChanged = true; R.level = "low"; R.reasons = [why].concat(R.reasons || []); this._log("Auto-sync NOT applied: output changed after the test (" + why + "); measured total " + Math.round(dec.totalMs) + " ms; pre-mic claim " + (dec.preClaimMs == null ? "n/a" : Math.round(dec.preClaimMs)) + " ms, post-mic claim " + Math.round(pc.ms) + " ms"); return; }
      if (dec.noCompare || dec.preClaimMs == null) {   // the comparison the pre-mic reading could not give (Bill: 53 ms speaker reading), now from the same route
        dec.compareClaimMs = pc.ms; dec.compareSrc = "after the mic"; dec.claimDiffMs = dec.totalMs - pc.ms;
        if (Math.abs(dec.claimDiffMs) < XL.CAP_LIMITS.confirmMs) { dec.action = "confirmed"; dec.applyTotalMs = null; } else { dec.action = "apply"; dec.applyTotalMs = dec.applyTotalMs || Math.round(dec.totalMs); }
        R.action = dec.action; dec.noCompare = null;
      }
    }
    _commitCap(R, mic) {
      const dec = R.capDecision, d = this.d, st = (x) => (x == null || !isFinite(x) ? "?" : Math.round(x));
      const line = "Auto-sync (capture timestamps, " + dec.signals.join(" + ") + "): Bluetooth/car loop " + st(dec.loopMs) + " ms, speaker baseline loop " + st(dec.baseLoopMs) + " ms -> differential " + st(dec.differentialMs) + " ms; + the speaker's own claim " + (dec.baseClaimKnown ? st(R.baseUsed.claimMs) : "unknown") + " = measured total " + st(dec.totalMs) +
        " ms; Chrome's claim before the mic opened " + (dec.preClaimMs == null ? "n/a" : st(dec.preClaimMs) + " ms (" + dec.preClaimSrc + ")") + "; Chrome's claim after the mic closed " + (dec.postClaimMs == null ? "n/a" : st(dec.postClaimMs) + " ms") + (dec.compareSrc ? " (used for the comparison: no same-route reading before the mic)" : "") + "; difference " + (dec.claimDiffMs == null ? "n/a" : (dec.claimDiffMs > 0 ? "+" : "") + st(dec.claimDiffMs) + " ms") +
        (dec.crossCheck && dec.crossCheck.graphDifferentialMs != null ? "; graph-clock cross-check differential " + st(dec.crossCheck.graphDifferentialMs) + " ms (" + (dec.crossCheck.consistent ? "consistent" : "NOT consistent") + ")" : "") + (dec.callMode ? "; the phone switched to call mode while the mic was open (claim fell " + st(R.route && R.route.callShiftMs) + " ms)" : "");
      if (dec.action === "confirmed") {
        R.confirmed = true; R.applied = false; R.noChange = true; this._log(line + " -> CONFIRMED: Chrome's estimate is already right, nothing changed (automatic mode kept)");
        AutoSync.lastConfirmed = { t: Date.now(), totalMs: dec.totalMs, claimMs: dec.preClaimMs, postClaimMs: dec.postClaimMs, diffMs: dec.claimDiffMs };
        return;
      }
      if (typeof d.applyVerified === "function") {
        try { const u = d.applyVerified(dec.applyTotalMs, { measuredMs: dec.totalMs, noCompare: dec.noCompare || null, preClaimMs: dec.preClaimMs, postClaimMs: dec.postClaimMs, compareSrc: dec.compareSrc || null, diffMs: dec.claimDiffMs, differentialMs: dec.differentialMs, callMode: !!dec.callMode, level: dec.level }); R.undo = typeof u === "function" ? u : null; R.applied = true; R.appliedTotalMs = dec.applyTotalMs; this._log(line + " -> APPLIED as the verified total " + dec.applyTotalMs + " ms (calibrated mode, this session; repeat Step 2 after refresh or reconnect)"); }
        catch (e) { R.applied = false; R.reasons.push("could not apply: " + e); this._log(line + " -> not applied (" + e + ")"); }
      } else { R.advisory = true; R.suggestedTotalMs = dec.applyTotalMs; this._log(line + " -> advisory only (nothing applied): suggested verified total " + dec.applyTotalMs + " ms"); }
    }
    // Everything the readout shows, in milliseconds.  residual = mic arrival - (start + the engine's own latency claim);
    // applied = residual - microphone delay.
    _capDebug(R, results) {
      const rnd = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10), dec = R.capDecision || null, pc = R.preClaim || null;
      return { loops: results.map((r) => (r.capLoopMs != null ? (r.signal || "?") + " " + rnd(r.capLoopMs) + " ms (" + r.capBursts + "/" + (r.capExpected||8) + ", snr " + rnd(r.capSnrDb) + ")" : (r.signal || "?") + " x: " + ((r.reasons && r.reasons[0]) || r.error || "no reading"))),
        quickClock: R.quick ? results[0]?.quickClock||null : null,
        quickCapture: R.quick ? results.map(r=>({signal:r.signal,expected:r.capExpected,burstDelaysMs:r.burstDelaysMs,burstSpreadMs:r.burstSpreadMs,matchedZ:r.measure?.trainZ,burstZ:r.measure?.bursts?.map(b=>b.z),rivalRatio:r.measure?.rivalRatio,chunks:r.captureChunks,firstLagMs:r.captureFirstLagMs,reason:r.capTs?.why||null})) : null,
        idleCheck: R.quick ? {late:R.idlePostProbe||null,gates:R.idleGates||null,recoveryGates:R.idleRecoveryGates||null,jitterGates:R.quickJitterGates||null,postPlayback:R.postClaim||null,before:R.route?.before||null,open:R.route?.open||null,after:R.route?.after||null,selectedProbeMedians:dec?.probeMedians||null} : null,
        graphLoops: results.map((r) => rnd(r.graphLoopMs)), preClaim: pc ? { ms: rnd(pc.ms), src: pc.src, n: pc.n, rangeMs: pc.rangeMs, stable: pc.stable, historicalMs: rnd(pc.historicalMs) } : null, postClaimMs: dec ? rnd(dec.postClaimMs) : null,
        base: R.capBase ? { loopMs: R.capBase.loopMs, claimMs: rnd(R.capBase.claimMs) } : R.baseUsed ? { loopMs: R.baseUsed.loopMs, claimMs: rnd(R.baseUsed.claimMs), graphLoopMs: R.baseUsed.graphLoopMs, savedAt: R.baseUsed.t } : null,
        differentialMs: dec ? rnd(dec.differentialMs) : null, totalMs: dec ? rnd(dec.totalMs) : null, claimDiffMs: dec ? rnd(dec.claimDiffMs) : null, action: dec ? dec.action : null, applied: R.applied ? R.appliedTotalMs : null,
        cross: dec && dec.crossCheck ? { graphDifferentialMs: rnd(dec.crossCheck.graphDifferentialMs), consistent: dec.crossCheck.consistent } : null, callMode: !!(dec && dec.callMode), callShiftMs: rnd(R.route && R.route.callShiftMs), twoSignals: this._needTwoSignals() };
    }
    _debug(R, results, mic) {
      const ok = results.filter((r) => r.rawMs != null), avg = (k) => ok.length ? ok.reduce((a, r) => a + (r[k] || 0), 0) / ok.length : null;
      const c = this.ctx || {}, rnd = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
      const b = ok[0] || results[0] || {}, rt = R.route || {}, L = R.mode === "listen";
      const micMs = R.mic && R.micMs != null ? R.micMs : b.lInMs;
      const listen = !L ? null : { captures: results.map((r) => (r.deltaMs != null && r.offsetMs != null ? rnd(r.deltaMs) + " ms (" + r.level + ")" : "x: " + ((r.reasons && r.reasons[0]) || r.error || "no result"))), refZ: rnd(b.measure && b.measure.refZ), phoneZ: rnd(b.measure && b.measure.phoneZ), ratio: rnd(b.measure && b.measure.ratio), reference: b.reference || null, rawDeltas: results.map((r) => rnd(r.deltaMs)) };
      return { mode: R.mode, listen, engine: b.engine || R.engineName || null, rawLoopMs: rnd(avg("loopMs")), detection: R.detection || null, detects: results.map((r) => r.detect || "-"), engineClaimMs: rnd(avg("engineClaimMs")), browserLatMs: rnd(avg("browserLatMs")), claimSrc: b.claimSrc || null, residualMs: rnd(avg("rawMs")),
        inMs: L ? null : rnd(micMs), inSource: L ? "not used" : R.mic && R.micMs != null ? "measured just now" : (b.lInSource || null), measuredMs: rnd(R.measuredMs), appliedMs: R.applied && R.offsetMs != null && !R.mic ? R.offsetMs : null, appliedTotalMs: R.applied && R.appliedTotalMs != null ? R.appliedTotalMs : null,
        tries: results.map((r) => (L ? (r.deltaMs == null ? "x" : rnd(r.deltaMs)) : (r.rawMs == null ? "x" : rnd(r.rawMs)))), btLikely: L ? !!((rt.before && rt.before.med >= 90) || (mic && mic.btOut)) : !!b.btLikely, held: R.tuneByEar ? "early answer on Bluetooth" : R.needBaseline ? "Bluetooth/car: measure this phone with Bluetooth off first" : R.needMicCal ? "mic delay unknown" : R.implausible ? "implausible" : R.routeChanged ? "audio route changed" : R.noAutoApply ? "recorder not precise" : null,
        ctxRate: c.sampleRate || null, baseLatMs: rnd((c.baseLatency || 0) * 1000), ctxOutLatMs: rnd((c.outputLatency || 0) * 1000),
        micReportedMs: mic && mic.settings && typeof mic.settings.latency === "number" ? rnd(mic.settings.latency * 1000) : null, mic: (mic && mic.label) || "", echoCancel: mic && mic.settings ? mic.settings.echoCancellation : null, micSettings: AutoSync.settingsLine(mic && mic.settings), micRequested: mic && mic.requested ? AutoSync.settingsLine(Object.assign({}, mic.requested, { latency: mic.requested.latency && mic.requested.latency.ideal })) : null, micRetried: mic ? String(mic.retried || false) : null, micProcessing: !!(mic && mic.processing), spreadMs: rnd(R.spreadMs), claimSource: b.claim || null,
        route: rt.before ? { beforeMs: rnd(rt.before.med), openMs: rnd(rt.open && rt.open.med), duringMs: results.map((r) => rnd(r.latMedMs)), afterMs: rnd(rt.after && rt.after.med), deltaMs: rnd(rt.deltaMs), stepMs: rnd(rt.stepMs), eventsBefore: rt.eventsBefore, eventsDuring: rt.eventsDuring, verifiable: rt.verifiable, changed: rt.changed, state: rt.changed ? "changed" : rt.verifiable ? "stable" : "unverified" } : null,
        capFlow: R.capFlow ? this._capDebug(R, results) : null,
        signal: b.signal || null, micAsk: (mic && mic.report) || null, workletError: b.workletError || null,
        recorder: b.recKind || null, overlaps: results.reduce((a, r) => a + (r.overlaps || 0), 0), gaps: results.reduce((a, r) => a + (r.gaps || 0), 0), maxGapMs: rnd(Math.max.apply(null, [0].concat(results.map((r) => r.maxGapMs || 0)))),
        confidence: R.confidence || null, capTs: (() => { const cs = results.map((r) => r.capTs).filter(Boolean); if (!cs.length) return null; const ok = cs.filter((c) => c.available);
          return ok.length ? { available: true, loops: cs.map((c) => (c.available ? rnd(c.captureLoopMs) : "x")), deltas: cs.map((c) => (c.available && c.graphMinusCaptureMs != null ? rnd(c.graphMinusCaptureMs) : "x")), maxJumpMs: rnd(Math.max.apply(null, ok.map((c) => c.maxJumpMs || 0))), captureSr: cs[0].captureSr || null, graphSr: cs[0].graphSr || null } : { available: false, why: cs[0].why, captureSr: cs[0].captureSr || null, graphSr: cs[0].graphSr || null }; })(),
        callShift: (() => { const dur = results.map((r) => r.latMedMs).filter((x) => x != null).sort((x, y) => x - y); if (!rt.before || rt.before.med == null || !dur.length) return null;
          const sh = rt.before.med - dur[dur.length >> 1]; return { shiftMs: rnd(sh), correctedResidualMs: rnd(avg("rawMs") - sh) }; })(),
        rivalRatio: rnd(b.measure && b.measure.rivalRatio), alts: b.measure && b.measure.alts ? b.measure.alts.map((x) => (x.dMs > 0 ? "+" : "") + x.dMs + " ms (" + x.n + "/"+(R.quick?5:8)+", " + x.pw + ")").join("; ") : null, readings: R.readings ? R.readings.map(rnd) : null };
    }

    // ---- own chirps -----------------------------------------------------------------------------------------------------
    async _runQuick(mic) {
      const ctx=this.ctx,d=this.d,fs=ctx.sampleRate,train=XL.makeQuickTrain(fs);
      let sim=null,cap=null,src=null,sampler=null,dst=null;
      const offsets=[],probes=[];
      const sample=()=>{
        const p0=perfNow(),c=ctx.currentTime,p1=perfNow();
        if(Number.isFinite(c)&&p1-p0<=2)offsets.push((p0+p1)/2-c*1000);
        probes.push(this._probeMs());
      };
      this._mute(true);
      try{
        let stream=mic.stream;
        if(d.simRoom){sim=this._simMicStream(ctx,d.simRoom);dst=ctx.createMediaStreamDestination();sim.out.connect(dst);stream=dst.stream;}
        cap=startCaptureTap(stream);
        if(!cap.available)return quickCaptureReadings(cap,NaN,fs);
        this._say("Measuring audio delay...",0.15);
        sample();sampler=setInterval(sample,17);
        await sleep(150);this._check();
        src=ctx.createBufferSource();const buf=ctx.createBuffer(1,train.samples.length,fs);buf.getChannelData(0).set(train.samples);
        src.buffer=buf;src.connect(d.wap.outputNode());if(sim)sim.attach(src);
        this._ownSource=src;const start=ctx.currentTime+0.12;src.start(start);
        await this._ownWait(Math.ceil((train.durationSec+0.12+1.65)*1000));this._check();
        sample();clearInterval(sampler);sampler=null;cap.stop();
        this._say("Checking measured delay...",0.8);
        const clock=quickClockMap(offsets,start);
        const readings=quickCaptureReadings(cap,clock.ok?clock.startPerf:NaN,fs,clock);
        for(const r of readings){r.quickClock=clock;r.captureChunks=cap.chunks.length;r.captureFirstLagMs=cap.firstLagMs;}
        const l=probes.filter(Number.isFinite).sort((a,b)=>a-b);
        if(l.length)for(const r of readings){r.latMedMs=l[l.length>>1];r.latMinMs=l[0];r.latMaxMs=l[l.length-1];}
        // Keep a local WAV for diagnostic export; no upload.
        if(cap.chunks.length){const samples=new Float32Array(cap.chunks.reduce((n,c)=>n+c.data.length,0));let pos=0;for(const c of cap.chunks){samples.set(c.data,pos);pos+=c.data.length;}AutoSync.lastRecording={samples,fs:cap.chunks[0].sr,t:Date.now(),info:"Quick Auto-sync shared microphone capture"};}
        this._log("Quick continuous capture: "+JSON.stringify({durationSec:train.durationSec,clock,captureChunks:cap.chunks.length,captureFirstLagMs:cap.firstLagMs,bursts:readings.map(r=>({signal:r.signal,delays:r.burstDelaysMs,spread:r.burstSpreadMs,why:r.capTs?.why}))}));
        return readings;
      }finally{
        if(sampler)clearInterval(sampler);
        if(cap&&cap.stop)cap.stop();
        if(src){try{src.stop();}catch(e){}try{src.disconnect();}catch(e){}}
        this._ownSource=null;
        if(sim)sim.close();if(dst)try{dst.disconnect();}catch(e){}
        this._mute(false);
      }
    }
    async _runOwn(mic, attempt, micMode) {
      const d = this.d, ctx = this.ctx, fs = ctx.sampleRate, capFlow = !!this._capFlowActive, train = XL.makeSignal(this._signalFor(attempt), fs);   // 0.6.10: ?signal= selects a test signal; 0.6.11: the capture-timestamp flow alternates sweep400 / noise500
      const A = { mode: "own", attempt, signal: train.name };
      let rec = null, stream = mic.stream, simTap = null, ce = null, sampler = null, latT = null, probeT = null;
      const maps = { ctx: [], perf: [], el: [], elPerf: [] }, probes = [];
      this._mute(true);
      // simulated acoustic path (tests): speaker -> delay -> noise -> microphone
      if (d.simRoom) { simTap = this._simMicStream(ctx, d.simRoom); stream = simTap.stream; }
      rec = await startRecorder(ctx, stream, simTap && simTap.out); if (rec.workletError) A.workletError = rec.workletError;
      let capStream = stream;
      if (d.simRoom && d.simRoom.capTs && simTap && simTap.out) { try { const dst = ctx.createMediaStreamDestination(); simTap.out.connect(dst); capStream = dst.stream; } catch (e) {} }
      const capTap = (!d.simRoom || d.simRoom.capTs) ? startCaptureTap(capStream) : { available: false, why: "simulated room" };
      try {
        this._say("Hold the phone near the speaker you listen on. Beeps are playing...", 0.15);
        await sleep(350); this._check();
        let claimArrival, claimNote;
        sampler = setInterval(() => { maps.ctx.push(ctx.currentTime); maps.perf.push(perfNow()); if (ce) { maps.el.push(ce.currentTime); maps.elPerf.push(perfNow()); } }, 20);
        probeT = setInterval(() => probes.push(this._probeMs()), 100);   // the output latency the browser reports, all through the beeps
        const lats = [];
        let startedCtx = null;
        if (d.wap) {
          const src = ctx.createBufferSource(), buf = ctx.createBuffer(1, train.samples.length, fs); buf.getChannelData(0).set(train.samples);
          src.buffer = buf; const g = ctx.createGain(); g.gain.value = 1; src.connect(g);
          g.connect(d.wap.outputNode()); if (simTap) simTap.attach(g);
          this._ownSource = src; startedCtx = ctx.currentTime + 0.35; src.start(startedCtx); A.engine = "webaudio";
          this._audioSnapshot("calibration chirps scheduled");
          const rawLats = []; latT = setInterval(() => { lats.push(this._outLatencySec()); rawLats.push(this._rawOutLatencySec()); }, 100);
          await this._ownWait(Math.round((train.durationSec + 0.35 + 2.6) * 1000)); this._check();
          this._audioSnapshot("calibration chirps finished");
          clearInterval(latT); latT = null;
          lats.sort((a, b) => a - b); A.outLatMs = lats.length ? lats[lats.length >> 1] * 1000 : 0;
          claimArrival = startedCtx + (lats.length ? lats[lats.length >> 1] : 0);
          rawLats.sort((a, b) => a - b); A.browserLatMs = rawLats.length ? rawLats[rawLats.length >> 1] * 1000 : null; A.claimSrc = this.claimSrc;
          claimNote = "compensation the player applies " + A.outLatMs.toFixed(0) + " ms [" + this.claimSrc + "], browser reading " + (A.browserLatMs == null ? "-" : A.browserLatMs.toFixed(0)) + " ms";
        } else {
          ce = this._ce || new Audio(); this._ce = ce;
          const url = wavUrl(train.samples, fs); ce.src = url; ce.loop = false;
          await ce.play().catch((e) => { throw new Error("could not play the test sound: " + e); });
          if (simTap) await simTap.attachElement(ce);
          A.engine = "element";
          try { await this._ownWait(Math.round((train.durationSec + 2.8) * 1000)); this._check(); }
          finally { try { ce.pause(); } catch (e) {} URL.revokeObjectURL(url); }
          // when did the element say position 0 was audible?  (the same clock the show player trusts: currentTime)
          const xs = [], ys = []; for (let i = 0; i < maps.el.length; i++) if (maps.el[i] > 0.05 && maps.el[i] < train.durationSec - 0.05 && (i === 0 || maps.el[i] !== maps.el[i - 1])) { xs.push(maps.elPerf[i]); ys.push(maps.el[i]); }
          const L = fitRobust(xs, ys); if (!L || Math.abs(L.a * 1000 - 1) > 0.03) throw new Error("the beep player did not run steadily");
          const perf0 = (0 - L.b) / L.a;
          const C = fitRobust(maps.perf, maps.ctx);   // ctx time as a function of perf time
          if (!C) throw new Error("no audio clock");
          claimArrival = C.a * perf0 + C.b; A.outLatMs = 0; claimNote = "element currentTime";
        }
        clearInterval(sampler); sampler = null; clearInterval(probeT); probeT = null;
        probes.sort((x, y) => x - y); if (probes.length) { A.latMedMs = probes[probes.length >> 1]; A.latMinMs = probes[0]; A.latMaxMs = probes[probes.length - 1]; }
        this._say("Working out the delay...", 0.8);
        await sleep(30);
        const a = assemble(rec); A.recSec = a.samples.length / fs; A.gaps = a.gaps; A.maxGapMs = a.maxGapMs; A.gapMs = a.gapMs; A.overlaps = a.overlaps; A.recKind = rec.kind; AutoSync.lastRecording = { samples: a.samples, fs, t: Date.now(), info: "Auto-sync " + (A.engine || "?") + ", recorder " + rec.kind + ", mic " + AutoSync.settingsLine(mic && mic.settings) };
        // 0.6.10: the capture-timestamp reading is independent of the primary detector: it runs (and is reported) even when the graph recording is damaged
        // or the primary detector finds nothing.  It only needs the beeps' own audio from MediaStreamTrackProcessor and the clock map.
        let capCtx = null;
        try {
          if (capTap.stop) capTap.stop();
          const offs = maps.ctx.map((c, i) => maps.perf[i] - c * 1000).sort((x, y) => x - y);
          const gw = (t) => t * 1000 + offs[offs.length >> 1];   // wall time (performance.now) at which the graph processes ctx time t
          const E = gw(d.quick && startedCtx != null ? startedCtx : claimArrival);                            // when the engine believes the first beep was audible
          const ca = offs.length ? captureArrival(capTap, train, fs, E) : { ok: false, why: "no clock map" };
          A.capTs = ca.ok ? { available: true, captureLoopMs: ca.perf - E, loopStartMs: startedCtx != null ? ca.perf - gw(startedCtx) : null, maxJumpMs: ca.maxJumpMs, chunks: ca.chunks, nBursts: ca.nBursts, snrDb: ca.snrDb, captureSr: ca.captureSr, graphSr: ca.graphSr, resampled: !!ca.resampled } : { available: false, why: ca.why, captureSr: ca.captureSr, graphSr: ca.graphSr };
          capCtx = { gw, ca };
        } catch (e) { A.capTs = { available: false, why: "error: " + e }; }
        if (capFlow && (a.gapMs > 80 || a.maxGapMs > 40)) A.graphDamaged = true;   // 0.6.11: the capture-timestamp reading does not use this recording
        if (!capFlow && (a.gapMs > 80 || a.maxGapMs > 40)) { A.level = "low"; A.reasons = ["the recording was damaged (gaps of " + a.maxGapMs.toFixed(0) + " ms, " + a.gapMs.toFixed(0) + " ms in all): the phone dropped microphone audio. Close other apps and try again"]; return A; }
        const claimIdx = (claimArrival - a.t0) * fs;
        A.recPeak = XL.peakLevel ? XL.peakLevel(a.samples) : null; A.claimMsInRec = claimIdx / fs * 1000;
        if (root.__xlDumpRec) root.__xlDumpRec = { fs, samples: Array.from(a.samples.slice(0, Math.min(a.samples.length, fs * 14))), claimIdx };
        // 0.6.9: the search window comes from the same limits the decision accepts (XL.LIMITS) plus this capture's microphone delay (computed first)
        const lat = d.quick ? {ms:0,source:"not used (Quick Auto-sync)"} : this._micLatency(mic.settings, ctx, mic.label, AutoSync.micSig(mic.settings, ctx && ctx.sampleRate, A.engine, A.recKind)); const lIn = lat.ms;
        const win = micMode ? XL.searchWindowMs(0, -50, 700) : capFlow ? XL.searchWindowMs(0, -50, XL.CAP_LIMITS.maxLoopMs) : XL.searchWindowMs(lIn);
        A.searchMs = [Math.round(win.loMs), Math.round(win.hiMs)];
        const m = XL.locateTrain(a.samples, fs, train, { searchLo: Math.max(0, claimIdx + win.loMs / 1000 * fs), searchHi: claimIdx + win.hiMs / 1000 * fs });
        A.detect = m.ok ? "heard" : (m.ambiguous || m.delayStep ? "heard, rejected" : "not detected");
        A.measure = { delayStep: m.delayStep ? m.delayStepMs : null, alts: m.alts, rivalRatio: m.rivalRatio, nBursts: m.nBursts, trainZ: m.trainZ, spreadMs: m.spreadMs, snrDb: m.snrDb, skewPpm: m.skewPpm, peak: m.peak };
        // Compare the raw estimators without influencing calibration decisions or playback.
        // Capture timestamps may contain platform bias. Input stats may not include the
        // entire graph delivery delay; neither is a proven absolute output measurement.
        if (!d.simRoom && startedCtx != null) {
          const stats = AutoSync.captureInputStats(mic.stream);
          const graph = m.ok ? (a.t0 + m.lagSamples / fs - startedCtx) * 1000 : null;
          const capture = A.capTs && A.capTs.available ? A.capTs.loopStartMs : null;
          const fmt = v => Number.isFinite(v) ? v.toFixed(1) : "n/a";
          const candidate = stats && stats.totalFrames > 0 && stats.averageLatency > 0 && Number.isFinite(graph) ? graph - stats.averageLatency : null;
          this._log("One-step diagnostics (not applied; " + train.name + "): absolute capture loop " + fmt(capture) + " ms; graph loop " + fmt(graph) + " ms; graph minus capture " + fmt(Number.isFinite(graph) && Number.isFinite(capture) ? graph-capture : null) + " ms; mic track stats " + (stats ? JSON.stringify(stats) : "unavailable") + "; graph minus average input latency " + fmt(candidate) + " ms; existing baseline " + fmt(lat.ms) + " ms (" + lat.source + ")");
        }
        if (capFlow) {   // 0.6.11: the capture-timestamp loop (scheduled start -> heard, by capture time) is the measurement; the graph-clock detector is the cross-check
          const ct = A.capTs && A.capTs.available ? A.capTs : null;
          A.capFlow = true; A.capLoopMs = ct && ct.loopStartMs != null ? ct.loopStartMs : null; A.capBursts = ct ? ct.nBursts : null; A.capSnrDb = ct ? ct.snrDb : null;
          A.graphLoopMs = m.ok && startedCtx != null ? (a.t0 + m.lagSamples / fs - startedCtx) * 1000 : null;
          if (m.ok) { A.rawMs = (a.t0 + m.lagSamples / fs - claimArrival) * 1000; A.engineClaimMs = A.outLatMs || 0; A.loopMs = A.graphLoopMs; }
          const good = A.capLoopMs != null && A.capBursts >= 6;
          A.level = good ? (A.capBursts >= 7 ? "high" : "ok") : "low";
          if (!good) A.reasons = [A.capTs && !A.capTs.available ? "capture-timestamp method: " + A.capTs.why : "capture-timestamp method: only " + (A.capBursts || 0) + " of 8 beeps found"];
          return A;
        }
        if (!m.ok) { A.level = "low"; A.reasons = m.reasons.length ? m.reasons : ["could not find the beeps"]; return A; }
        const raw = (a.t0 + m.lagSamples / fs - claimArrival) * 1000;   // mic arrival minus when the engine believed it audible
        A.engineClaimMs = A.outLatMs || 0; A.loopMs = raw + A.engineClaimMs;   // loop = scheduled start -> heard by the microphone
        if (capCtx && capCtx.ca.ok && A.capTs) A.capTs.graphMinusCaptureMs = capCtx.gw(a.t0 + m.lagSamples / fs) - capCtx.ca.perf;   // needs the primary detection
        A.btLikely = (A.outLatMs || 0) >= 90 || !!(mic && mic.btOut) || !!(d.simRoom && d.simRoom.btOut);
        A.legacyBaselineOk = lat.source === "measured" && Number.isFinite(lat.baseClaimMs) && lat.baseClaimMs < 90;
        const dec = XL.decideOwn(Object.assign({ rawMs: raw }, m), micMode ? { lInMs: 0, lInSource: "measured", btLikely: true, minMs: -50, maxMs: 700 }
          : { lInMs: lIn, lInUncMs: lat.uncMs, lInSource: lat.source, btLikely: A.btLikely, claimMs: Math.max(A.outLatMs || 0, A.latMedMs || 0), allowBt: !!(d.simRoom && d.simRoom.allowBt), baselineOk: lat.source === "measured" && lat.baseClaimMs != null && lat.baseClaimMs < 90, legacyRouteTrial: !!d.legacyRouteTrial && A.recKind === "worklet", deadMs: (lat.source === "measured" || lat.source === "sim") ? 15 : 30 });
        if (this._baselineNote && !micMode) dec.reasons.push(this._baselineNote);
        if (a.gaps > 0 && a.maxGapMs > 20) { dec.reasons.push("the recording had a gap (" + a.maxGapMs.toFixed(0) + " ms)"); if (dec.level === "high") dec.level = "ok"; }
        if (mic.settings && mic.settings.echoCancellation === true) { dec.reasons.push("this phone keeps echo cancellation on, which can hide its own beeps"); }
        Object.assign(A, dec, { rawMs: raw, claim: claimNote, lInMs: micMode ? 0 : lIn, lInSource: micMode ? "-" : lat.source });
        return A;
      } finally { if (this._ownSource) { try { this._ownSource.stop(); this._ownSource.disconnect(); } catch (e) {} this._ownSource = null; } if (capTap && capTap.stop) capTap.stop(); if (sampler) clearInterval(sampler); if (latT) clearInterval(latT); if (probeT) clearInterval(probeT); try { rec.stop(); } catch (e) {} this._mute(false); if (simTap) simTap.close(); }
    }

    // ---- listen to the radio / show speakers ----------------------------------------------------------------------------------
    async _runListen(mic) {
      const d = this.d, ctx = this.ctx, fs = ctx.sampleRate, cl = d.client;
      const A = { mode: "listen" };
      // Wait (never fail) for a song with enough time left: between songs the show position is negative or the song is about to end.
      let refAudio = null, file = null;
      const t0w = perfNow(), maxWaitMs = AutoSync.SONG_WAIT_MAX_MS;
      for (;;) {
        this._check();
        const st = cl && cl.state, pos = cl && st && st.playing && st.file ? cl.showPosition() : null;
        if (st && st.playing && st.file && pos !== null) {
          if (st.file !== file || !refAudio) { file = st.file; this._say("Getting the show audio ready...", 0.08); refAudio = await this._decodeShowFile(file, ctx); this._check(); continue; }
          const w = AutoSync.songWindow(pos, refAudio.samples.length / refAudio.fs);
          if (w.ok) break;
          A.waited = true;
          if (perfNow() - t0w > maxWaitMs) { A.level = "low"; A.error = "song-wait"; A.reasons = ["no song with enough time left started within " + Math.round(maxWaitMs / 1000) + " s (" + w.why + ")"]; return A; }
          this._say(w.why === "starting" ? "Waiting for the next song to start..." : "This song is about to end: waiting for the next one...", 0.1);
        } else {
          if (perfNow() - t0w > 15000) { A.level = "low"; A.error = "no-show"; A.reasons = ["the show is not playing right now: start listening and wait until the page says it is in sync, then try again"]; return A; }
          this._say("Waiting for the show to play...", 0.1);
        }
        await sleep(400);
      }
      A.waitedMs = Math.round(perfNow() - t0w);
      const maps = { ctx: [], perf: [] };
      let stream = mic.stream, simTap = null;
      if (d.simRoom) { simTap = this._simMicStream(ctx, d.simRoom, { listen: true }); stream = simTap.stream; }
      const rec = await startRecorder(ctx, stream, simTap && simTap.out);
      let sampler = null, probeT = null; const probes = [];
      try {
        probeT = setInterval(() => probes.push(this._probeMs()), 100);   // output delay the browser reports during the capture (route watch)
        sampler = setInterval(() => { maps.ctx.push(ctx.currentTime); maps.perf.push(perfNow()); }, 20);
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
        const a = assemble(rec); A.recSec = a.samples.length / fs; A.gaps = a.gaps; A.maxGapMs = a.maxGapMs; A.gapMs = a.gapMs; A.overlaps = a.overlaps; A.recKind = rec.kind; AutoSync.lastRecording = { samples: a.samples, fs, t: Date.now(), info: "Auto-sync " + (A.engine || "?") + ", recorder " + rec.kind + ", mic " + AutoSync.settingsLine(mic && mic.settings) };
        if (a.gapMs > 80 || a.maxGapMs > 40) { A.level = "low"; A.reasons = ["the recording was damaged (gaps of " + a.maxGapMs.toFixed(0) + " ms): the phone dropped microphone audio. Try again"]; return A; }
        const C = fitRobust(maps.perf, maps.ctx); if (!C) throw new Error("no audio clock");
        const showPosAtCtx = (tc) => cl.showPositionAtPerf((tc - C.b) / C.a);
        const slice = (arr, t0, t1) => arr.subarray(Math.max(0, Math.round(t0 * fs)), Math.min(arr.length, Math.round(t1 * fs)));
        const win = (rs, re, refOff, refLen) => {   // recording [rs, re) seconds; reference = file [pos(rs)+refOff, +refLen)
          const p = showPosAtCtx(a.t0 + rs); if (p === null || !isFinite(p)) { A.winWhy = "no show position"; return null; }
          const r0 = Math.round((p + refOff) * refAudio.fs); if (r0 < 0 || r0 + refLen * refAudio.fs > refAudio.samples.length) { A.winWhy = "show position " + p.toFixed(1) + " s of " + (refAudio.samples.length / refAudio.fs).toFixed(1) + " s"; return null; }
          return { rec: slice(a.samples, rs, re), ref: refAudio.samples.subarray(r0, r0 + Math.round(refLen * refAudio.fs)) };
        };
        const wA = win(0.2, 5.2, 0.5, 3.0), wB = win(6.5, 11.5, 0.5, 3.0);
        if (!wA || !wB) { A.level = "low"; A.reasons = ["the show song is too short or just ended (" + (A.winWhy || "?") + "): try again while a longer song is playing"]; return A; }
        if (root.__xlDump) root.__xlDump = { fs, refFs: refAudio.fs, recA: Array.from(wA.rec), recB: Array.from(wB.rec), refA: Array.from(wA.ref), refB: Array.from(wB.ref) };   // test/debug hook
        const m = XL.locateDualAB(wA.rec, wB.rec, wA.ref, wB.ref, fs, { searchLo: 0.15 * fs, searchHi: 1.6 * fs });
        A.measure = { refZ: m.refZ, phoneZ: m.phoneZ, ratio: m.ratio, gamma: m.gamma, two: m.two };
        const dec = XL.decideDual(m, d.getOffsetMs());
        if (/xlisten-marker/i.test(file)) A.reference = "marker"; else { A.reference = "music"; if (dec.level === "high") dec.level = "ok"; }
        Object.assign(A, dec, { deltaMs: m.deltaMs });
        return A;
      } finally { try { clearInterval(probeT); probes.sort((x, y) => x - y); if (probes.length) { A.latMedMs = probes[probes.length >> 1]; A.latMinMs = probes[0]; A.latMaxMs = probes[probes.length - 1]; } } catch (e) {} try { clearInterval(sampler); } catch (e) {} try { rec.stop(); } catch (e) {} this._mute(false); if (simTap) simTap.close(); }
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
    // add it so the simulated speaker is consistent), micDelayMs (the microphone path's own delay, added to the acoustic delay), micUnknown (the player does not know it: assumed value), noise (0..1 amplitude), gain, radio: {delayMs, gain} }
    _simMicStream(ctx, room, o) {
      const out = ctx.createGain(), mix = ctx.createGain(); mix.gain.value = room.gain == null ? 0.5 : room.gain;
      const delay = ctx.createDelay(3); delay.delayTime.value = Math.max(0, ((room.claimMs != null ? room.claimMs : (this._rawOutLatencySec() * 1000)) + (room.extraDelayMs || 0) + (room.micDelayMs || 0)) / 1000);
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
        if (this.d.wap) { this.d.wap.tapNode = mix; try { if (this.d.wap._gain) this.d.wap._gain.connect(mix); } catch (e) {} } else if (this.d.el && this.d.el.captureStream) { const s = this.d.el.captureStream(); const n = ctx.createMediaStreamSource(s); n.connect(mix); self._n = n; }
      }
      return self;
    }
  }

  const api = { AutoSync, wavUrl, assemble, startRecorder, fitLine, fitRobust, startCaptureTap, captureArrival, quickCaptureReadings, quickClockMap, getMic, openSafariBuiltInMic, isAppleBuiltInMic, micReport, workletReady, MIC_BASE, setAudioSession, prepareCaptureSession, stopMicStream, get workletLoads() { return workletLoads; } };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.XLAutoSync = api;
})(typeof self !== "undefined" ? self : this);
