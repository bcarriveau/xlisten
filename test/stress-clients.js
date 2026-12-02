#!/usr/bin/env node
// Fan-out stress: N phones on the plugin WebSocket + parallel audio downloads.
// Usage: node test/stress-clients.js [N=300] [--sim harness/fpp-sim]
"use strict";
const { spawn } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os");
const N = parseInt(process.argv[2] || "300", 10);
const ROOT = path.resolve(__dirname, "..");
const PORT = 8399;
(async () => {
  const conf = path.join(os.tmpdir(), `ps-stress-${process.pid}.conf`);
  fs.writeFileSync(conf, `Port = "${PORT}"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT, "--truth-port", String(PORT + 1)], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((r) => sim.stderr.on("data", (d) => String(d).includes("SIM_READY") && r()));
  await new Promise((r) => setTimeout(r, 2000)); // let the show start
  const stats = Array.from({ length: N }, () => ({ open: false, state: 0, pong: 0, lat: [] }));
  const socks = stats.map((s, i) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.onopen = () => { s.open = true; s.timer = setInterval(() => ws.send(JSON.stringify({ t: "ping", id: 1, c: performance.now() })), 1000); };
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === "state") s.state++; if (m.t === "pong") { s.pong++; s.lat.push(performance.now() - m.c); } };
    return ws;
  });
  const dl = Array.from({ length: 20 }, () => fetch(`http://127.0.0.1:${PORT}/audio/song-a.mp3`).then((r) => r.arrayBuffer()).then((b) => b.byteLength));
  await new Promise((r) => setTimeout(r, 6000));
  const sizes = await Promise.all(dl);
  const status = await (await fetch(`http://127.0.0.1:${PORT}/status.json`)).json();
  socks.forEach((w, i) => { clearInterval(stats[i].timer); w.close(); });
  sim.kill("SIGTERM");
  fs.unlinkSync(conf);
  const opened = stats.filter((s) => s.open).length;
  const minState = Math.min(...stats.map((s) => s.state));
  const lat = stats.flatMap((s) => s.lat).sort((a, b) => a - b);
  const p95 = lat[Math.floor(lat.length * 0.95)];
  const okDl = sizes.every((b) => b === fs.statSync(path.join(ROOT, "harness/media/music/song-a.mp3")).size);
  console.log(`clients ${N}: opened ${opened}, server saw ${status.clients}, min state msgs/client in 6 s ${minState}, ping RTT p95 ${p95.toFixed(1)} ms, 20 parallel full downloads ok=${okDl}`);
  const pass = opened === N && status.clients === N && minState >= 15 && okDl;
  console.log(pass ? "RESULT: PASS" : "RESULT: FAIL");
  process.exit(pass ? 0 : 1);
})();
