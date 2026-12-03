#!/usr/bin/env node
/*
 * Headless end-to-end test:
 *   harness/fpp-sim (real plugin code, simulated FPP callbacks)
 *     -> plugin WebSocket (MiniServer)
 *     -> www/sync-engine.js (the exact browser engine)
 *     -> VirtualAudio (models a phone's <audio>: clock drift, seek latency,
 *        coarse currentTime) behind a simulated Wi-Fi link (delay + jitter).
 * Ground truth comes from the sim on a separate, undelayed socket.
 *
 * Usage: node test/headless-sync-test.js [--sim harness/fpp-sim] [--port 8199]
 * Exit code 0 = all assertions passed.
 */
"use strict";
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const { PhoneSyncClient } = require("../www/sync-engine.js");

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(__dirname, "..");
const SIM = path.resolve(ROOT, opt("--sim", "harness/fpp-sim"));
const PORT = parseInt(opt("--port", "8199"), 10);
const TRUTH_PORT = PORT + 1;
// --server: phones talk to the standalone server (HA add-on binary) which gets
// timing relayed from the plugin inside the sim (ForwardTo), like show Pi -> HA.
const SERVER = args.includes("--server") ? path.resolve(ROOT, opt("--server-bin", "server/phonesync-server")) : "";
// --ws-url wss://host:8443/ws : phones use an already-running server (e.g. the
// HA add-on container behind nginx TLS); the sim plugin relays to --relay-port.
const EXT_WS = opt("--ws-url", "");
const PLUGIN_PORT = SERVER || EXT_WS ? PORT + 2 : PORT;
const RELAY_PORT = parseInt(opt("--relay-port", String(PORT + 3)), 10);
const CLIENT_WS = EXT_WS || `ws://127.0.0.1:${PORT}/ws`;
const STATUS_URL = EXT_WS ? EXT_WS.replace(/^ws/, "http").replace(/\/ws$/, "/status.json") : `http://127.0.0.1:${PORT}/status.json`;
const now = () => performance.now();

// ---------------------------------------------------------------- VirtualAudio
class VirtualAudio {
  constructor({ driftPpm = 0, seekDelayMs = [80, 200], loadDelayMs = 300, quantMs = 0, noiseMs = 0 }) {
    Object.assign(this, { driftPpm, seekDelayMs, loadDelayMs, quantMs, noiseMs });
    this._pos = 0; this._t = now(); this._rate = 1; this.paused = true;
    this.readyState = 0; this.seeking = false; this.duration = 600; this._src = "";
  }
  _adv() { // advance internal position to now
    const t = now();
    if (!this.paused && !this.seeking) this._pos += (t - this._t) / 1000 * this._rate * (1 + this.driftPpm * 1e-6);
    this._t = t;
  }
  get trueTime() { this._adv(); return this._pos; }     // what the speaker is playing
  get currentTime() {                                    // what JS can observe
    let p = this.trueTime;
    if (this.quantMs) p = Math.floor(p * 1000 / this.quantMs) * this.quantMs / 1000;
    if (this.noiseMs) p += (Math.random() - 0.5) * this.noiseMs / 1000;
    return p;
  }
  set currentTime(x) {
    this._adv();
    this.seeking = true;
    const d = this.seekDelayMs[0] + Math.random() * (this.seekDelayMs[1] - this.seekDelayMs[0]);
    clearTimeout(this._seekT);
    this._seekT = setTimeout(() => { this._adv(); this._pos = x; this._t = now(); this.seeking = false; }, d);
  }
  get playbackRate() { return this._rate; }
  set playbackRate(r) { this._adv(); this._rate = r; }
  get src() { return this._src; }
  set src(s) { this._src = s; this.readyState = 0; this._adv(); this._pos = 0; clearTimeout(this._loadT);
    this._loadT = setTimeout(() => { this.readyState = 4; }, this.loadDelayMs); }
  load() {}
  play() { this._adv(); this.paused = false; return Promise.resolve(); }
  pause() { this._adv(); this.paused = true; }
}

// ---------------------------------------------------------------- simulated Wi-Fi
function makeNetWS({ baseMs = 10, jitterMs = 30 }) {
  const ctl = { blockedUntil: 0, current: null };
  class NetWS {
    constructor(url) {
      this.readyState = 0;
      this._lastIn = 0; this._lastOut = 0;
      ctl.current = this;
      if (now() < ctl.blockedUntil) { // Wi-Fi down: connection fails
        setTimeout(() => { this.readyState = 3; this.onclose && this.onclose({}); }, 50);
        return;
      }
      const ws = this._ws = new WebSocket(url);
      ws.onopen = () => { this.readyState = 1; this.onopen && this.onopen({}); };
      ws.onclose = () => { if (this.readyState !== 3) { this.readyState = 3; this.onclose && this.onclose({}); } };
      ws.onerror = () => {};
      ws.onmessage = (ev) => {
        const at = Math.max(this._lastIn, now() + baseMs + Math.random() * jitterMs); // TCP keeps order
        this._lastIn = at;
        setTimeout(() => { if (this.readyState === 1) this.onmessage && this.onmessage({ data: ev.data }); }, at - now());
      };
    }
    send(d) {
      const at = Math.max(this._lastOut, now() + baseMs + Math.random() * jitterMs);
      this._lastOut = at;
      setTimeout(() => { try { this._ws && this._ws.readyState === 1 && this._ws.send(d); } catch (e) {} }, at - now());
    }
    close() { try { this._ws && this._ws.close(); } catch (e) {} }
  }
  ctl.drop = (ms) => { // abrupt Wi-Fi loss
    ctl.blockedUntil = now() + ms;
    const c = ctl.current;
    if (c && c.readyState === 1) { c.readyState = 3; c.close(); c.onclose && c.onclose({}); }
  };
  ctl.WS = NetWS;
  return ctl;
}

// ---------------------------------------------------------------- truth
const truth = { file: "", playing: false, pos: 0, recvAt: 0, changeAt: 0 };
function truthPosNow() { return truth.playing ? truth.pos + (now() - truth.recvAt) / 1000 : truth.pos; }
function connectTruth() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${TRUTH_PORT}/ws`);
    ws.onopen = () => res(ws);
    ws.onerror = rej;
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data), t = now();
      const predicted = truthPosNow();
      if (m.file !== truth.file || m.playing !== truth.playing || Math.abs(m.pos - predicted) > 0.1) truth.changeAt = t;
      Object.assign(truth, { file: m.file, playing: m.playing, pos: m.pos, recvAt: t });
    };
  });
}

// ---------------------------------------------------------------- clients
const clients = [];
let T0 = now();
function addClient(name, audioOpts, netOpts, limits = { p95: 20, max: 40 }) {
  const audio = new VirtualAudio(audioOpts);
  const net = makeNetWS(netOpts);
  const c = new PhoneSyncClient({ wsUrl: CLIENT_WS, audio, WebSocketImpl: net.WS, audioBase: "/audio/" });
  const rec = { name, limits, c, audio, net, startedAt: now(), events: [], samples: [], pauseLag: [] };
  c.start();
  clients.push(rec);
  return rec;
}

function measure() {
  const t = now();
  for (const r of clients) {
    // steady state = 6 s after anything that legitimately disturbs sync
    const settledFrom = Math.max(truth.changeAt, r.startedAt, r.reconnectAt || 0, r.c.lastSeekAt) + 6000;
    // convergence: time from a disturbance until |err| < 20 ms
    const disturb = Math.max(truth.changeAt, r.startedAt);
    if (disturb !== r.lastDisturb) { r.lastDisturb = disturb; r.convPending = disturb; }
    const playing = !r.audio.paused && !r.audio.seeking;
    if (truth.playing && playing && truth.file && r.c.loadedFile === truth.file.replace(/\.fseq$/, ".mp3")) {
      const err = r.audio.trueTime - truthPosNow();
      if (r.convPending && Math.abs(err) < 0.02) { r.conv = (r.conv || []).concat(t - r.convPending); r.convPending = 0; }
      r.samples.push({ t: t - T0, err, settled: t >= settledFrom, file: truth.file, rate: r.audio.playbackRate, obs: r.c.lastErr });
    }
    if (!truth.playing && !r.audio.paused) r.pausedLate = (r.pausedLate || 0) + 50; // still playing after show stopped
  }
}

function pct(a, p) { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

async function main() {
  if (!fs.existsSync(SIM)) { console.error(`missing ${SIM}; run: make -C harness`); process.exit(2); }
  const conf = path.join(require("os").tmpdir(), `phonesync-test-${process.pid}.conf`);
  fs.writeFileSync(conf, `Port = "${PLUGIN_PORT}"\nGlobalOffsetMs = "0"\n` + (SERVER || EXT_WS ? `ForwardTo = "127.0.0.1:${RELAY_PORT}"\n` : ""));
  let server = null;
  if (SERVER) {
    if (!fs.existsSync(SERVER)) { console.error(`missing ${SERVER}; run: make -C server`); process.exit(2); }
    server = spawn(SERVER, ["--port", String(PORT), "--bind", "127.0.0.1", "--www", path.join(ROOT, "www"), "--music", path.join(ROOT, "harness/media/music"),
      "--relay-port", String(RELAY_PORT), "--no-multisync"], { stdio: ["ignore", "ignore", "pipe"] });
    await new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error("server did not start")), 5000); let log = "";
      server.stderr.on("data", (d) => { log += d; process.stderr.write(d); if (log.includes("PHONESYNC_READY")) { clearTimeout(to); res(); } });
    });
  }
  const sim = spawn(SIM, ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT,
    "--truth-port", String(TRUTH_PORT), "--once"], { stdio: ["ignore", "ignore", "pipe"] });
  let simLog = "";
  const done = new Promise((res) => sim.on("exit", res));
  await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("sim did not start")), 5000);
    sim.stderr.on("data", (d) => { simLog += d; process.stderr.write(d); if (simLog.includes("SIM_READY")) { clearTimeout(to); res(); } });
  });
  const tws = await connectTruth();
  const t0 = now();
  const at = (s, fn) => setTimeout(fn, s * 1000 - (now() - t0));

  // A: decent phone from the start
  addClient("A good phone", { driftPpm: 80, seekDelayMs: [60, 150] }, { baseMs: 8, jitterMs: 20 });
  // C: will lose Wi-Fi for 3 s mid-song (t=28 s, during song-a after resume)
  const C = addClient("C wifi drop", { driftPpm: 150, seekDelayMs: [80, 200] }, { baseMs: 10, jitterMs: 30 });
  at(28, () => { console.error("[test] C: Wi-Fi drop 3 s"); C.net.drop(3000); C.reconnectAt = now() + 3000; });
  // B: slow phone joining mid-song (t=6 s), coarse currentTime, worse Wi-Fi
  at(6, () => { console.error("[test] B joins mid-song"); addClient("B late+slow phone", { driftPpm: -250, seekDelayMs: [150, 400], quantMs: 20, noiseMs: 4 }, { baseMs: 25, jitterMs: 60 },
    // coarse currentTime (20 ms steps) hides up to 20 ms (mean ~10 ms) of bias from the
    // engine; it joins late and seeks slowly, so fewer settled samples (minN).
    { p95: 45, max: 90, minN: 40 }); });

  const mt = setInterval(measure, 50);
  await done;
  clearInterval(mt);
  tws.close();
  for (const r of clients) r.c.stop();
  fs.unlinkSync(conf);
  let serverStatus = null;
  if (server || EXT_WS) {
    try { serverStatus = await (await fetch(STATUS_URL)).json(); } catch (e) { console.error("status fetch failed", e.message); }
    if (server) server.kill("SIGTERM");
    if (serverStatus) console.log(`[server] input=${JSON.stringify(serverStatus.input)} cbStats=${JSON.stringify(serverStatus.cbStats)}`);
  }

  // ---- report
  let ok = simLog.includes("SCENARIO_COMPLETE");
  console.log("\n=== fpp-phone-sync headless sync test ===");
  console.log("client               settled-n  meanms  p50ms  p95ms  maxms  all-p95ms  seeks  reconnects  seekLead  late-after-stop  converge(max s)");
  for (const r of clients) {
    const s = r.samples.filter((x) => x.settled).map((x) => Math.abs(x.err) * 1000);
    const all = r.samples.map((x) => Math.abs(x.err) * 1000);
    const p50 = pct(s, 0.5), p95 = pct(s, 0.95), mx = Math.max(...s);
    const signed = r.samples.filter((x) => x.settled).map((x) => x.err * 1000);
    const mean = signed.reduce((a, b) => a + b, 0) / Math.max(1, signed.length);
    console.log(`${r.name.padEnd(20)} ${String(s.length).padStart(9)}  ${mean.toFixed(1).padStart(6)}  ${p50.toFixed(1).padStart(5)}  ${p95.toFixed(1).padStart(5)}  ${mx.toFixed(1).padStart(5)}  ${pct(all, 0.95).toFixed(0).padStart(9)}  ${String(r.c.stats.seeks).padStart(5)}  ${String(r.c.stats.reconnects).padStart(10)}  ${(r.c.seekLeadSec * 1000).toFixed(0).padStart(6)}ms  ${String(r.pausedLate || 0).padStart(8)}ms  ${((Math.max(0, ...(r.conv || [0]))) / 1000).toFixed(1).padStart(8)}`);
    if (process.env.DBG) { const d = r.c.diagnostics(); console.log('  diag', JSON.stringify({ seeks: d.seeks, rateChanges: d.rateChanges, rateUnsafe: d.rateUnsafe, rateHiccups: d.rateHiccups, rh: d.rh, resyncs: d.resyncs, reanchors: d.reanchors, wdWhy: d.wdWhy })); }
    const pass = s.length > (r.limits.minN || 80) && p95 < r.limits.p95 && mx < r.limits.max && (r.pausedLate || 0) < 4000;
    if (!pass) { ok = false; console.log(`  FAIL: ${r.name}`); }
  }
  if (process.env.DUMP) fs.writeFileSync(process.env.DUMP, JSON.stringify(clients.map((r) => ({ name: r.name, samples: r.samples }))));
  console.log(ok ? "\nRESULT: PASS" : "\nRESULT: FAIL");
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
