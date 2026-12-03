#!/usr/bin/env node
/*
 * 0.5.1: song change with the screen locked.  Fake clock, no sockets.
 *
 * A locked page gets its window timers throttled (we model 1/min: Chrome's "intensive throttling" once a page has made no
 * audible sound for a while, which is exactly the gap between two songs).  Only events still run promptly: the
 * WebSocket message with the new song, a finished fetch/decode.  The test checks how long after FPP starts the
 * next song the phone is audibly in sync (|error| < 20 ms) with
 *   old = 0.5.0 behaviour (eventWake off: everything waits for the throttled timer)
 *   new = 0.5.1 (state message and decode completion run a tick at once)
 * for three cases: next song announced ahead and cached; announced but not cached; never announced (no 'prepare').
 * Also: the worker timer is used when a Worker exists, and falls back to setInterval when it does not.
 */
"use strict";
const { PhoneSyncClient } = require("../www/sync-engine.js");
const { WebAudioPlayer } = require("../www/webaudio-player.js");
const { FakeCtx } = require("./fake-webaudio.js");

const rnd = (() => { let s = 77; return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); })();

async function scenario({ eventWake, announce, annBefore, cachedMs, fetchMs = 2500, throttleMs = 60000 }) {
  let T = 0; const SRV = 5000;
  const jobs = [];                                           // fetches completing at a fake time
  const fetchFake = () => new Promise((res) => jobs.push({ at: T + fetchMs, res: () => res({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }) }));
  const ctx = new FakeCtx({ T: () => T, rnd, driftPpm: -80, latencySec: 0.085 });
  const audio = new WebAudioPlayer({ ctx, fetch: fetchFake, now: () => T });
  const c = new PhoneSyncClient({ wsUrl: "x", audio, now: () => T, WebSocketImpl: function () {}, audioBase: "/audio/", tuning: { eventWake } });
  if (process.env.DBG2 && eventWake) c.onStatus = (x) => { if (T > 99000 && T < 125000) console.log('   st', T, x.mode, x.err); };
  c.running = true;                                          // (start() would create real timers)
  const pings = [], inflight = []; let nextPing = 0;
  c.ws = { readyState: 1, send(m) { const j = JSON.parse(m); if (j.t === "ping") pings.push(j); } };
  c._schedulePing = (d) => { nextPing = T + d; };
  // show: song-a plays 0..SONG s, FPP then opens song-b, which starts GAP s later at position 0
  const SONG = 100, GAP = 8; let showStart = 0, file = "song-a.mp3", playing = true, epoch = 1, bStart = (SONG + GAP) * 1000;
  const truthPos = () => (T - showStart) / 1000;
  const state = () => ({ t: "state", epoch, file, playing, pos: truthPos(), at: T + SRV, cb: T + SRV, rate: 1 });
  c._onMessage(JSON.stringify(state()));
  const res = { startedAt: null, inSyncAt: null };
  let lastTickTimer = 0;
  for (let ms = 0; ms <= (SONG + GAP + 70) * 1000; ms += 10) {
    T = ms; await null; await null; await null; await null; await null; await null;
    // FPP side events
    if (ms === SONG * 1000) { playing = false; c._onMessage(JSON.stringify(Object.assign(state(), { playing: false }))); }
    if (ms === (SONG + GAP - (annBefore || 7)) * 1000 && announce) c._onMessage(JSON.stringify({ t: "prepare", file: "song-b.mp3" }));
    if (ms === bStart) { file = "song-b.mp3"; playing = true; showStart = T; epoch = 1; c._onMessage(JSON.stringify(state())); }
    if (playing && ms % 22 === 0) { c.state = Object.assign({}, c.state, { pos: file === c.state.file ? truthPos() : c.state.pos }); if (c.state.file === file) { c.state.at = T + SRV; c.state.cb = T + SRV; } }
    // timers: ping loop is also a window timer; model it throttled the same way
    if (ms >= nextPing && ms - lastTickTimer >= 0) { nextPing = Infinity; c._ping(); }
    while (pings.length) { const p = pings.shift(); inflight.push({ at: T + 10, id: p.id, s: T + 5 + SRV }); }
    while (inflight.length && inflight[0].at <= T) { const x = inflight.shift(); c._onMessage(JSON.stringify({ t: "pong", id: x.id, s: x.s, r: x.s })); }
    // finished fetches (events): deliver, let promises run
    for (const j of jobs.slice()) if (j.at <= T) { jobs.splice(jobs.indexOf(j), 1); j.res(); await null; await null; await null; await null; }
    // throttled timer tick: before the show 5 s apart (screen just locked), afterwards `throttleMs`
    const period = ms < SONG * 1000 - 5000 ? 200 : throttleMs;
    if (ms - lastTickTimer >= period) { lastTickTimer = ms; c._tick(); await null; await null; await null; await null; }
    if (ms >= bStart && !audio.paused && res.startedAt === null) res.startedAt = (ms - bStart) / 1000;
    if (ms >= bStart && res.inSyncAt === null && ms % 50 === 0) {
      const a = ctx.audible(); if (a != null && file === "song-b.mp3" && Math.abs(a - truthPos()) < 0.02 && c.loadedFile === "song-b.mp3") res.inSyncAt = (ms - bStart) / 1000;
    }
    if (ms === SONG * 1000 + 500 && announce && cachedMs) { /* cached: the announce above already fetched it (fetchMs after announce) */ }
  }
  res.wakes = c._wakes; res.loaded = c.loadedFile;
  if (process.env.DBG) console.log('  dbg', eventWake, JSON.stringify(c.state), 'paused', audio.paused, 'rs', audio.readyState, 'src', audio.src, 'stalled', audio.stalled, 'pos', c.showPosition(), 'clock', c.clock.offset);
  return res;
}

(async () => {
  let ok = true; const check = (cnd, m) => { if (!cnd) { ok = false; console.log("  FAIL: " + m); } };
  const f = (x) => (x == null ? "never (>70 s)" : x.toFixed(1) + " s");
  console.log("SIMULATED: screen locked, window timers throttled to one tick per 60 s; seconds from FPP starting song B until it is audibly in sync (<20 ms)");
  const rows = [];
  for (const [name, o] of [["announced 7 s ahead, cached", { announce: true }], ["not announced, not cached (3 s download+decode)", { announce: false, fetchMs: 3000 }], ["announced 1 s before start, slow Wi-Fi (6 s download)", { announce: true, annBefore: 1, fetchMs: 6000 }]]) {
    const a = await scenario(Object.assign({ eventWake: false }, o)), b = await scenario(Object.assign({ eventWake: true }, o));
    console.log(`${name.padEnd(52)} 0.5.0: ${f(a.inSyncAt).padStart(12)}   0.5.1: ${f(b.inSyncAt).padStart(8)}  (wakes ${b.wakes})`);
    rows.push([name, a, b]);
  }
  check(rows[0][2].inSyncAt != null && rows[0][2].inSyncAt < 2, "announced+cached: should start within 2 s");
  check(rows[1][2].inSyncAt != null && rows[1][2].inSyncAt < 8, "uncached: should join within 8 s");
  check(rows[2][2].inSyncAt != null && rows[2][2].inSyncAt < 10, "late announce + slow Wi-Fi: should join within 10 s");
  check(rows.every(([, a, b]) => b.inSyncAt != null && (a.inSyncAt == null || a.inSyncAt > b.inSyncAt + 5)), "0.5.0 should be much later than 0.5.1 under throttling");
  // worker timer: used when available, not when not
  {
    const made = []; const g = globalThis;
    g.Worker = function (u) { made.push(u); this.postMessage = () => {}; this.terminate = () => { this.dead = true; }; };
    g.Blob = function () {}; g.URL = { createObjectURL: () => "blob:x", revokeObjectURL() {} };
    const c = new PhoneSyncClient({ wsUrl: "x", audio: { paused: true, pause() {} }, now: () => 0, WebSocketImpl: function () { this.close = () => {}; }, tuning: {} });
    c.start(); const used = !!c._worker; c.stop();
    delete g.Worker; delete g.Blob; delete g.URL;
    const c2 = new PhoneSyncClient({ wsUrl: "x", audio: { paused: true, pause() {} }, now: () => 0, WebSocketImpl: function () { this.close = () => {}; }, tuning: {} });
    c2.start(); const none = !c2._worker; c2.stop();
    check(used && none, "worker timer: used=" + used + " fallback=" + none);
    console.log(`worker timer: used when Worker exists (${used}), falls back to setInterval when not (${none})`);
  }
  console.log(ok ? "\nRESULT: PASS" : "\nRESULT: FAIL"); process.exit(ok ? 0 : 1);
})();
