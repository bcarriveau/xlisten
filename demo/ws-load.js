#!/usr/bin/env node
// N WebSocket-only "phones" (no audio decode) against the real plugin, each also downloading the
// current mp3 once (like a phone that just joined), pinging once a second.  Prints a JSON summary
// and, if DOCKER is set, fppd CPU% sampled from `docker stats` while the load is on.
//   node ws-load.js [N=150] [seconds=20] [--plugin http://127.0.0.1:8099]
"use strict";
const { execSync } = require("child_process");
const N = parseInt(process.argv[2] || "150", 10), SECS = parseInt(process.argv[3] || "20", 10);
const pi = process.argv.indexOf("--plugin");
const base = pi > 0 ? process.argv[pi + 1] : "http://127.0.0.1:8099";
const wsBase = base.replace(/^http/, "ws");
const stats = Array.from({ length: N }, () => ({ open: false, states: 0, pongs: 0, rtt: [], closed: false }));
let mp3Bytes = 0, mp3Done = 0, mp3Fail = 0;
const cpu = [];
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
(async () => {
  const t0 = performance.now();
  let file = null;
  for (let i = 0; i < N; i++) {
    const s = stats[i], ws = new WebSocket(wsBase + "/ws");
    ws.onopen = () => { s.open = true; s.timer = setInterval(() => ws.send(JSON.stringify({ t: "ping", id: 1, c: performance.now() })), 1000); };
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === "state") { s.states++; if (m.file && !file) file = m.file; } if (m.t === "pong") { s.pongs++; s.rtt.push(performance.now() - m.c); } };
    ws.onclose = () => { s.closed = true; clearInterval(s.timer); };
    s.ws = ws;
    if (i % 25 === 24) await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 1500));
  // everybody downloads the song at once (worst case: a crowd arrives together)
  if (file) await Promise.all(stats.map(async () => { try { const r = await fetch(`${base}/audio/${encodeURIComponent(file)}`); const b = await r.arrayBuffer(); mp3Bytes += b.byteLength; mp3Done++; } catch (e) { mp3Fail++; } }));
  const tEnd = performance.now() + SECS * 1000;
  while (performance.now() < tEnd) {
    if (process.env.DOCKER) { try { cpu.push(parseFloat(execSync(`${process.env.DOCKER} stats --no-stream --format '{{.CPUPerc}}' ${process.env.CONTAINER || "fpp95"}`, { timeout: 8000 }).toString().replace("%", ""))); } catch (e) {} }
    else await new Promise((r) => setTimeout(r, 2000));
  }
  const open = stats.filter((s) => s.open).length, rtts = stats.flatMap((s) => s.rtt);
  const status = await (await fetch(base + "/status.json")).json();
  const out = { clients: N, opened: open, unexpectedClosed: stats.filter((s) => s.closed).length, pluginReportsClients: status.clients,
    stateMsgsPerClientPerS: +(stats.reduce((a, s) => a + s.states, 0) / N / ((performance.now() - t0) / 1000)).toFixed(2),
    pongRttMs: { p50: +pct(rtts, 0.5).toFixed(1), p95: +pct(rtts, 0.95).toFixed(1), p99: +pct(rtts, 0.99).toFixed(1), max: +Math.max(...rtts).toFixed(1) },
    mp3Downloads: { ok: mp3Done, failed: mp3Fail, MB: +(mp3Bytes / 1e6).toFixed(1), file },
    fppdContainerCpuPercent: cpu.length ? { samples: cpu.length, mean: +(cpu.reduce((a, b) => a + b, 0) / cpu.length).toFixed(1), max: Math.max(...cpu) } : null };
  console.log(JSON.stringify(out));
  stats.forEach((s) => { try { s.ws.close(); } catch (e) {} });
  process.exit(0);
})();
