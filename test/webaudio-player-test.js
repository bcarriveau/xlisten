#!/usr/bin/env node
/*
 * WebAudioPlayer + engine: screen-off / interruption recovery, stream-route latency,
 * low-memory loading and fallback.  Fake clock, fake AudioContext (test/fake-webaudio.js).
 */
"use strict";
const { PhoneSyncClient } = require("../www/sync-engine.js");
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { FakeCtx, FakeEl } = require("./fake-webaudio.js");

let T = 0;
const rnd = (() => { let s = 777; return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();
const okFetch = (log) => (u) => { if (log) log.push(u); return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }); };
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await null; };
let ok = true;
const check = (c, m) => { if (!c) { ok = false; console.log("  FAIL: " + m); } };
const pct = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

function mk({ route = "keepalive", extraSec = 0, estMs = 40, ctxOpts = {}, onFatal } = {}) {
  T = 0;
  const ctx = new FakeCtx(Object.assign({ T: () => T, rnd, extraSec }, ctxOpts));
  const el = new FakeEl();
  const fetched = [];
  const p = new WebAudioPlayer({ ctx, el, route, streamExtraMs: estMs, fetch: okFetch(fetched), now: () => T, onFatal });
  const c = new PhoneSyncClient({ wsUrl: "x", audio: p, now: () => T, WebSocketImpl: function () {}, audioBase: "/audio/" });
  c.ws = { readyState: 1, send() {} }; c.clock.offset = 0;
  p.onRecover = () => c.resync();
  c.state = { t: "state", epoch: 1, file: "song.mp3", playing: true, pos: 0, at: 0, cb: 0, rate: 1 };
  return { ctx, el, p, c, fetched };
}
async function drive(env, seconds, events = [], sample) {
  const { c, p, ctx } = env;
  for (let ms = 0; ms <= seconds * 1000; ms += 10) {
    T = ms; c.state.cb = T;
    for (const e of events) if (!e.done && ms >= e.at) { e.done = true; e.fn(); }
    if (ms % c.o.tickMs === 0) { c._tick(); await tick(); }
    if (sample && ms % 50 === 0) sample(ms);
  }
}

(async () => {
  // ---- 1. screen off for 20 s: the browser interrupts the context, then lets go -----------------
  {
    const env = mk(); await env.p.unlock();
    const errs = [], rates = [];
    let resumedAt = null;
    const ev = [{ at: 60000, fn: () => env.ctx.browserSuspend("interrupted") }, { at: 80000, fn: () => { env.ctx.browserResume(); resumedAt = 80000; } }];
    await drive(env, 130, ev, (ms) => {
      const a = env.ctx.audible();
      if (a != null && ms > 30000) { const e = (a - ms / 1000) * 1000; if (ms < 60000 || ms > 83000) errs.push(e); if (ms > 80000 && ms < 83000) rates.push([ms, e]); }
    });
    const before = errs.slice(0, 600).map(Math.abs), after = errs.slice(-600).map(Math.abs);
    const seeksAfter = env.c.stats.seeks;
    console.log(`1 interruption 20 s: audible p95 before ${pct(before, .95).toFixed(1)} ms, after ${pct(after, .95).toFixed(1)} ms; seeks ${seeksAfter}; resyncs ${env.c.stats.resyncs}; stalls ${env.p.stalls}, resumes ${env.p.resumes}`);
    check(env.p.stalls === 1 && env.p.resumes === 1, "stall/resume counted");
    check(pct(after, .95) < 6, "re-locked after resume: p95 " + pct(after, .95));
    check(env.c.stats.resyncs >= 1, "engine resynced");
    // within 3 s of resume the sound is already in place (one seek, not a slew)
    const w = rates.map((x) => Math.abs(x[1]));
    check(w.length > 0 && pct(w, .5) < 25, "in place within 3 s of resume: median " + (w.length ? pct(w, .5).toFixed(1) : "n/a"));
  }

  // ---- 2. the system pauses our element (audio focus lost) while the context keeps running --------
  {
    const env = mk(); await env.p.unlock();
    let pausedAt = false;
    await drive(env, 50, [{ at: 30000, fn: () => { env.el.pause(); pausedAt = true; } }]);
    check(env.el.paused === false && env.el.plays >= 2, `element restarted after being paused (plays ${env.el.plays})`);
    console.log(`2 element paused by system: restarted=${!env.el.paused} plays=${env.el.plays} stalls=${env.p.stalls} resumes=${env.p.resumes}`);
    check(env.p.stalls >= 1 && env.p.resumes >= 1, "element pause counted as a stall and recovery");
  }

  // ---- 3. stream route: latency compensation ------------------------------------------------------
  for (const [est, real] of [[40, 0.040], [40, 0.060]]) {
    const env = mk({ route: "stream", extraSec: real, estMs: est }); await env.p.unlock();
    const errs = [];
    await drive(env, 120, [], (ms) => { const a = env.ctx.audible(); if (a != null && ms > 30000) errs.push((a - ms / 1000) * 1000); });
    const mean = errs.reduce((x, y) => x + y, 0) / errs.length, d = env.c.diagnostics();
    console.log(`3 stream route, estimate ${est} ms vs real ${real * 1000} ms: audible mean error ${mean.toFixed(1)} ms (expected about ${(est - real * 1000).toFixed(0)}: the sound is late by the amount the estimate is short), p95 ${pct(errs.map(Math.abs), .95).toFixed(1)}; diag route=${d.route} clock=${d.clock} streamExtraMs=${d.streamExtraMs}`);
    check(env.el.srcObject && env.el.srcObject.fake, "element plays the context's MediaStream");
    check(d.route === "stream" && d.clock.endsWith("+stream") && d.streamExtraMs === est, "diagnostics expose the stream route");
    check(Math.abs(mean - (est - real * 1000)) < 4, "bias matches the estimate error: " + mean.toFixed(1));
  }
  {
    const env = mk({ route: "keepalive" }); await env.p.unlock();
    check(env.el.loop === true && env.el.srcObject === null, "keepalive element loops its own file");
    const d = env.c.diagnostics(); check(d.route === "keepalive" && !d.clock.endsWith("+stream"), "keepalive route has no stream term");
  }

  // ---- 4. memory: compressed prefetch, decode just before the switch ------------------------------------
  {
    const env = mk(); const { p, ctx, fetched } = env;
    p.src = "/a.mp3"; await tick(10);
    check(p.readyState === 4 && ctx.decodes === 1, "current track decoded (" + ctx.decodes + ")");
    p.play(); await tick(3);
    p.prefetch("/b.mp3"); await tick(10);
    check(fetched.includes("/b.mp3") && ctx.decodes === 1 && !p._next, "next track fetched as bytes only, not decoded");
    p.currentTime = 100; T += 1000; void p.currentTime; await tick();
    check(ctx.decodes === 1, "not decoded while far from the end");
    p.currentTime = 285; T += 1000; void p.currentTime; await tick(10);
    check(ctx.decodes === 2 && p._next && p._next.url === "/b.mp3", "decoded 25 s before the end (" + ctx.decodes + ")");
    const decodedBefore = ctx.decodes;
    p.src = "/b.mp3"; await tick(10);
    check(ctx.decodes === decodedBefore && p.readyState === 4 && p._buf && p._buf.id === 2 && !p._next, "switch uses the pre-decoded buffer, nothing decoded twice");
    check(p._bytes.size === 0, "compressed bytes released");
    p.src = "/c.mp3"; check(p._buf === null, "old PCM dropped before the on-demand decode starts");
    await tick(10); check(p.readyState === 4 && p._buf.id === 3, "on-demand decode works");
    console.log(`4 memory: decodes=${ctx.decodes}, buffers held=${[p._buf, p._next && 1].filter(Boolean).length}, bytes cached=${p._bytes.size}`);
  }

  // ---- 5. fallback trigger ---------------------------------------------------------------------------------------
  {
    let fatal = 0, why = "";
    const env = mk({ onFatal: (w) => { fatal++; why = w; } }); env.ctx.failDecode = 2; const origTO = global.setTimeout;
    global.setTimeout = (f) => { origTO(f, 0); return 0; };
    env.p.src = "/bad.mp3"; await new Promise((r) => origTO(r, 30));
    global.setTimeout = origTO;
    console.log(`5 decode failure: onFatal called ${fatal}x (${why})`);
    check(fatal === 1, "onFatal after repeated decode failures");
    let fatal2 = 0;
    const env2 = mk({ onFatal: () => fatal2++ }); env2.p.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
    global.setTimeout = (f) => { origTO(f, 0); return 0; };
    env2.p.src = "/net.mp3"; await new Promise((r) => origTO(r, 30));
    global.setTimeout = origTO;
    check(fatal2 === 0, "network errors retry, they do not trigger the fallback");
    env2.p._gen++; // stop retries
  }

  // ---- 6. engine swap (Web Audio -> element) --------------------------------------------------------------------
  {
    const env = mk(); const calls = [];
    const fakeEl = { paused: true, playbackRate: 1, readyState: 4, duration: 300, currentTime: 0, pause() { calls.push("pause"); }, play() { this.paused = false; return Promise.resolve(); }, load() {} };
    env.c.setAudio(fakeEl);
    check(env.c.audio === fakeEl && env.c.loadedFile === null && env.c.seekLeadSec > 0, "setAudio resets lead learning for a non-exact backend");
    env.c._tick(); check(String(fakeEl.src).includes("song.mp3"), "engine loads the file on the new backend");
  }
  // ---- 7. 0.6.7: the browser's reported output latency drops by 165 ms mid-session although the real delay does not change ----------
  // (Bill, Android Chrome + Bluetooth: "right at 0, later needs +165, a reload fixes it").  Without the lock the engine follows what the
  // browser reports, so the sound ends up ~165 ms off while its own error reading stays ~0.  With the lock (default) the first stable
  // reading is kept for the session and the ignored change is logged.
  for (const lock of [false, true]) {
    const env = mk({ ctxOpts: { latencySec: 0.3 } }); env.p.lockClaim = lock;
    let mis = 0;
    const ots = env.ctx.getOutputTimestamp.bind(env.ctx);
    env.ctx.getOutputTimestamp = () => { const r = ots(); r.contextTime += mis; return r; };   // reports less latency by `mis` (contextTime later)
    await env.p.unlock();
    const errs = [], own = [], evs = [];
    await drive(env, 150, [{ at: 60000, fn: () => { mis = 0.165; } }], (ms) => {
      const a = env.ctx.audible();
      if (a != null && ms > 30000) { errs.push([ms, (a - ms / 1000) * 1000]); }
      if (ms > 30000 && env.c.lastErr != null) own.push([ms, env.c.lastErr * 1000]);
      if (ms % 1000 === 0) for (const e of env.p.drainLatEvents()) evs.push(e);
    });
    const late = errs.filter((x) => x[0] > 110000).map((x) => x[1]), early = errs.filter((x) => x[0] > 40000 && x[0] < 58000).map((x) => x[1]);
    const mLate = pct(late, 0.5), mEarly = pct(early, 0.5), ownLate = pct(own.filter((x) => x[0] > 110000).map((x) => x[1]), 0.5);
    console.log(`  reported latency -165 ms, lock=${lock}: true sound error before ${mEarly.toFixed(0)} ms, after ${mLate.toFixed(0)} ms (engine's own reading ${ownLate.toFixed(0)} ms), claim ${env.p.audibleLatency * 1000 | 0} ms; events: ${evs.join(" | ")}`);
    check(Math.abs(mEarly) < 25, "before the drop the sound is in sync (" + mEarly.toFixed(0) + ")");
    if (lock) check(Math.abs(mLate) < 40 && env.p.lockedMs > 250 && env.p.lockIgnored === 1 && evs.some((e) => /claim locked/.test(e)) && evs.some((e) => /ignored a reported latency change/.test(e)), "lock: the settled claim is kept, the sound stays in sync (" + mLate.toFixed(0) + "), the ignored change is logged");
    else check(Math.abs(Math.abs(mLate) - 165) < 40, "no lock: the engine follows the browser's report, so the sound is ~165 ms off (" + mLate.toFixed(0) + ") while its own error reads " + ownLate.toFixed(0));
  }
  // a REAL change (Bluetooth speaker switched off: delay really falls to 60 ms) must still be followed: lock released after 4 s below 90 ms
  {
    const env = mk({ ctxOpts: { latencySec: 0.3 } }); env.p.lockClaim = true; await env.p.unlock();
    const errs = []; const evs = [];
    await drive(env, 150, [{ at: 60000, fn: () => { env.ctx.latencySec = 0.06; } }], (ms) => {
      const a = env.ctx.audible(); if (a != null && ms > 100000) errs.push((a - ms / 1000) * 1000);
      if (ms % 1000 === 0) for (const e of env.p.drainLatEvents()) evs.push(e);
    });
    const m = pct(errs, 0.5);
    console.log(`  real change 300 -> 60 ms: sound error afterwards ${m.toFixed(0)} ms; events: ${evs.join(" | ")}`);
    check(Math.abs(m) < 30 && evs.some((e) => /released/.test(e)), "a real drop to a phone-speaker delay releases the lock and is followed (" + m.toFixed(0) + ")");
  }
  // a device event releases the lock, the page calls it; and a new unlock() starts a session afresh
  {
    const env = mk({ ctxOpts: { latencySec: 0.3 } }); env.p.lockClaim = true; await env.p.unlock();
    await drive(env, 20, []); check(env.p.lockedMs > 250, "claim locked after the first seconds (" + env.p.lockedMs + ")");
    env.p.releaseLock("audio device changed"); check(env.p.lockedMs == null && /released/.test(env.p.drainLatEvents().join("|")), "releaseLock clears the lock and logs it");
  }
  // separate histories: a read that falls back to outputLatency does not enter the timestamp median
  {
    const env = mk({ ctxOpts: { latencySec: 0.3 } }); await env.p.unlock(); env.p.lockClaim = false;
    await drive(env, 10, []);
    const ts0 = env.p._hist.ts.length, fb0 = env.p._hist.fb.length;
    check(ts0 >= 8 && fb0 <= 2, "timestamp reads fill the timestamp history only (" + ts0 + "/" + fb0 + ")");
    env.ctx.getOutputTimestamp = () => ({ contextTime: 0, performanceTime: 0 }); env.p._lastTs = null;
    env.p.audibleCtxTime(); check(env.p._hist.fb.length >= 1 && env.p._hist.ts.length === ts0, "fallback reads go to their own history");
  }
  // the keep-alive tone also runs in the Web Audio graph (into ctx.destination on the keep-alive route)
  {
    const env = mk(); await env.p.unlock();
    check(!!(env.p._kaNode && env.p._kaNode._ka && env.p._kaNode.loop), "graph keep-alive node created on unlock");
    env.p.shutdown(); check(env.p._kaNode == null, "and stopped on shutdown");
  }
  // ---- 8. 0.6.7: a speaker's locked delay is remembered across loads (Chrome's fresh claim can differ from load to load) --------------
  for (const mode of ["stored", "none", "late-answer"]) {
    const env = mk({ ctxOpts: { latencySec: 0.3 } }); env.p.lockClaim = true;       // the real Bluetooth delay is 300 ms
    let mis = 0.165, calls = 0, saved = null;                // ... but this load, Chrome reports 165 ms less
    const ots = env.ctx.getOutputTimestamp.bind(env.ctx);
    env.ctx.getOutputTimestamp = () => { const r = ots(); r.contextTime += mis; return r; };
    env.p.getStored = () => { calls++; if (mode === "none") return null; if (mode === "late-answer" && T < 1000) return undefined; return 0.3; };
    env.p.onLocked = (sec) => { saved = sec; };
    await env.p.unlock();
    const errs = [], evs = [];
    await drive(env, 60, [], (ms) => { const a = env.ctx.audible(); if (a != null && ms > 20000) errs.push((a - ms / 1000) * 1000); if (ms % 1000 === 0) for (const e of env.p.drainLatEvents()) evs.push(e); });
    const m = pct(errs, 0.5);
    console.log(`  new load, Chrome says 135 ms, stored 300 ms (${mode}): sound error ${m.toFixed(0)} ms, lock source ${env.p.lockSrc}; events: ${evs.join(" | ")}`);
    if (mode === "none") check(Math.abs(Math.abs(m) - 165) < 40 && saved != null && env.p.lockSrc === "fresh", "no stored value: the fresh (wrong) claim is used and then saved (" + m.toFixed(0) + ")");
    else check(Math.abs(m) < 30 && env.p.lockSrc === "stored" && saved == null && evs.some((e) => /session start: fresh claim 13\d ms.*stored for this speaker 300 ms/.test(e)), mode + ": the stored 300 ms is used, the fresh claim is logged next to it (" + m.toFixed(0) + ")");
  }
  // ---- 9. 0.6.7: a short timestamp outage must not move the music (fallback outputLatency+baseLatency is 120 ms off) ---------------------
  {
    const env = mk({ ctxOpts: { latencySec: 0.085 } }); env.p.lockClaim = false; env.ctx.outputLatency = 0.205; env.ctx.baseLatency = 0.01;   // fallback says 215 ms, timestamps say 85 ms
    const ots = env.ctx.getOutputTimestamp.bind(env.ctx); let out = false;
    env.ctx.getOutputTimestamp = () => (out ? { contextTime: 0, performanceTime: 0 } : ots());
    env.p._lastTs = null; await env.p.unlock();
    const errs = [], evs = []; let seeks0 = null;
    await drive(env, 100, [{ at: 60000, fn: () => { out = true; env.p._lastTs = null; seeks0 = env.c.stats.seeks; } }, { at: 62000, fn: () => { out = false; } }], (ms) => { const a = env.ctx.audible(); if (a != null && ms > 62500) errs.push((a - ms / 1000) * 1000); if (ms % 1000 === 0) for (const e of env.p.drainLatEvents()) evs.push(e); });
    const m = pct(errs, 0.5);
    console.log(`  2 s timestamp outage with a 120 ms-off fallback: sound error after ${m.toFixed(0)} ms, seeks during ${env.c.stats.seeks - seeks0}; events: ${evs.join(" | ") || "none"}`);
    check(Math.abs(m) < 25 && env.c.stats.seeks - seeks0 === 0, "a short source switch does not move or seek the music (" + m.toFixed(0) + ")");
  }
  // ---- 10. 0.6.8 fault injection: a WRONG initial reading and a WRONG stored value (true Bluetooth delay 300 ms) ----------------------
  for (const lock of [false, true]) {
    const env = mk({ ctxOpts: { latencySec: 0.3 } }); env.p.lockClaim = lock;
    let mis = 0.165; const ots = env.ctx.getOutputTimestamp.bind(env.ctx);
    env.ctx.getOutputTimestamp = () => { const r = ots(); r.contextTime += mis; return r; };   // Chrome first says 135 ms ...
    await env.p.unlock();
    const errs = [], evs = [];
    await drive(env, 90, [{ at: 30000, fn: () => { mis = 0; } }], (ms) => { const a = env.ctx.audible(); if (a != null && ms > 60000) errs.push((a - ms / 1000) * 1000); if (ms % 1000 === 0) for (const e of env.p.drainLatEvents()) evs.push(e); });   // ... then the correct 300
    const m = pct(errs, 0.5), div = evs.filter((e) => /ignored a reported latency change/.test(e));
    console.log(`  wrong first reading 135 -> later 300 (lock ${lock ? "ON" : "off, default"}): sound error ${m.toFixed(0)} ms; divergence events ${div.length}: ${div[0] || "-"}`);
    if (!lock) check(Math.abs(m) < 25, "default (no lock): a wrong first reading is corrected once the browser reports the right value (" + m.toFixed(0) + ")");
    else check(div.length >= 1 && /browser now says (29\d|30\d) ms/.test(div[0]), "lock ON: keeps the wrong value (" + m.toFixed(0) + " ms, the known risk of ?lock=1) but logs the browser diverging by >30 ms");
  }
  {
    const env = mk({ ctxOpts: { latencySec: 0.3 } });   // default options, as the page creates it in 0.6.8 (no getStored)
    env.p.getStored = () => 0.135;                        // a WRONG stored value from 0.6.7
    await env.p.unlock(); const errs = [];
    await drive(env, 40, [], (ms) => { const a = env.ctx.audible(); if (a != null && ms > 20000) errs.push((a - ms / 1000) * 1000); });
    const m = pct(errs, 0.5);
    console.log(`  wrong stored value 135 (true 300), default options: sound error ${m.toFixed(0)} ms, lock source "${env.p.lockSrc || "-"}"`);
    check(Math.abs(m) < 25 && env.p.lockSrc !== "stored", "a stored (unverified) latency is never applied by default (" + m.toFixed(0) + ")");
  }
  // timing log: rows, events, trimming, text
  {
    const { TimingLog } = require("../www/timing-log.js"); let now = 0;
    const L = new TimingLog({ keepMs: 600000, now: () => now });
    for (let i = 0; i < 400; i++) { now = i * 2000; L.sample({ state: "running", outMs: 300, baseMs: 10, tsMs: 290, claimMs: i < 200 ? 300 : 135, latSteps: i < 200 ? 0 : 1 }, { err: 0.002, rate: 1, driftPpm: 5, file: i < 100 ? "a.mp3" : "b.mp3" }, { vis: i === 150 ? "hidden" : "visible", seeks: 0, reanchors: 0 }); }
    const t = L.text("hdr");
    check(L.rows.length <= 301 && L.rows[0].t >= 197, "log keeps about the last 10 minutes (" + L.rows.length + " rows)");
    check(/applied claim moved 300 -> 135/.test(t) && /song: b\.mp3/.test(t) && /page hidden/.test(t) && /output-latency step followed/.test(t), "log shows claim move, song change, visibility and step events");
    check(t.split("\n")[0] === "hdr" && /APPLIED 135/.test(t), "log text has header and claim column");
  }
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL");
  process.exit(ok ? 0 : 1);
})();
