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
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL");
  process.exit(ok ? 0 : 1);
})();
