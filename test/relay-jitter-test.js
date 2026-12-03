#!/usr/bin/env node
/*
 * FPP -> server relay under simulated Wi-Fi (the show Pi is on Wi-Fi at Bill's).
 *   harness/fpp-sim (real plugin, ForwardTo) --UDP--> jitter proxy --UDP--> server/phonesync-server
 *   (and back: the server's clock pings and the plugin's pongs go through the proxy too)
 * Link model, each direction independently, fixed seed:
 *   2-10 ms base, 10 % of packets +50..200 ms, a 400 ms "bufferbloat" burst every 7 s (+100..200 ms),
 *   a 1.2 s hold every 13 s (Wi-Fi power save: everything held, then released at once; Bill's
 *   real status showed maxGapMs 1249), 1 % loss.  UDP, so packets also arrive out of order.
 * Measures the SERVER's timeline (what a perfect phone would follow) against the sim's ground
 * truth, for PSYN v1 (arrival time, the 0.4.x behaviour) and v2 (FPP send time + clock sync).
 *   node test/relay-jitter-test.js [--seconds 75] [--port 8600] [--only v1|v2] [--no-jitter]
 */
"use strict";
const { spawn } = require("child_process");
const dgram = require("dgram");
const path = require("path"), fs = require("fs"), os = require("os");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(__dirname, "..");
const QUANT = opt("--quant", "0"), STEADY = opt("--steady", "0"), MODES = opt("--modes", "v1,v2,v2w3");
const SECONDS = +opt("--seconds", "75"), BASE = +opt("--port", "8600"), ONLY = opt("--only", ""), JITTER = !args.includes("--no-jitter");
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function linkModel(seed, t0) {
  const r = rng(seed); let lastHoldRelease = 0;
  return (t) => {                       // -> delivery time (ms) or null (lost)
    if (!JITTER) return t + 1;
    if (r() < 0.01) return null;
    const rel = t - t0;
    const g = rel % 13000;
    if (g >= 6000 && g < 7200) { lastHoldRelease = t + (7200 - g); return lastHoldRelease + r() * 3; }  // held, released together
    let d = 2 + r() * 8;
    if (r() < 0.10) d += 50 + r() * 150;
    if (rel % 7000 >= 3000 && rel % 7000 < 3400) d += 100 + r() * 100;
    return t + d;
  };
}

async function runMode(mode, portBase) {
  const win = mode === "v2w3" ? "3000" : "30000";
  const SIMPORT = portBase, TRUTH = portBase + 1, PROXY = portBase + 2, RELAY = portBase + 3, HTTP = portBase + 4;
  const conf = path.join(os.tmpdir(), `rj-${process.pid}-${mode}.conf`);
  fs.writeFileSync(conf, `Port = "${SIMPORT}"\nGlobalOffsetMs = "0"\nServeLocally = "0"\nForwardTo = "127.0.0.1:${PROXY}"\n` + (mode === "v1" ? `ForwardProtocol = "1"\n` : ""));
  const server = spawn(path.join(ROOT, "server/phonesync-server"), ["--port", String(HTTP), "--bind", "127.0.0.1", "--www", path.join(ROOT, "www"),
    "--music", path.join(ROOT, "harness/media/music"), "--relay-port", String(RELAY), "--no-multisync", "--timeline-window-ms", win], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; server.stderr.on("data", (d) => { l += d; if (l.includes("PHONESYNC_READY")) res(); }); });

  // proxy
  const t0 = now(), up = linkModel(11, t0), down = linkModel(29, t0);
  const A = dgram.createSocket("udp4"), B = dgram.createSocket("udp4");
  let pluginAddr = null;
  await new Promise((r) => A.bind(PROXY, "127.0.0.1", r)); await new Promise((r) => B.bind(0, "127.0.0.1", r));
  const schedule = (fn, at) => setTimeout(fn, Math.max(0, at - now()));
  A.on("message", (m, ri) => { pluginAddr = ri; const at = up(now()); if (at != null) schedule(() => { try { B.send(m, RELAY, "127.0.0.1"); } catch (e) {} }, at); });
  B.on("message", (m) => { const at = down(now()); if (at != null && pluginAddr) schedule(() => { try { A.send(m, pluginAddr.port, pluginAddr.address); } catch (e) {} }, at); });

  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT, "--truth-port", String(TRUTH), ...(+QUANT ? ["--quant-ms", QUANT] : []), ...(+STEADY ? ["--steady-sec", STEADY] : [])], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });

  // truth (undelayed)
  const truth = { file: "", playing: false, pos: 0, recvAt: 0, changeAt: 0 };
  const tpos = () => (truth.playing ? truth.pos + (now() - truth.recvAt) / 1000 : truth.pos);
  const tw = new WebSocket(`ws://127.0.0.1:${TRUTH}/ws`);
  tw.onmessage = (ev) => { const m = JSON.parse(ev.data), t = now(); const p = tpos();
    if (m.file !== truth.file || m.playing !== truth.playing || Math.abs(m.pos - p) > 0.1) { truth.changeAt = t; changes.push(t); }
    Object.assign(truth, { file: m.file, playing: m.playing, pos: m.pos, recvAt: t }); };
  // server timeline, as a phone with a perfect clock would see it
  let st = null, off = null, bestRtt = 1e9, epochs = 0; const jumps = [], changes = []; const pend = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${HTTP}/ws`);
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data), t = now();
    if (m.t === "pong" && pend.has(m.id)) { const c0 = pend.get(m.id), rtt = (t - c0) - (m.r - m.s); if (rtt < bestRtt) { bestRtt = rtt; off = ((m.s - c0) + (m.r - t)) / 2; } }
    if (m.t === "state") { if (st && m.epoch !== st.epoch) { epochs++; jumps.push({ t, d: `${st.file}@${st.pos.toFixed(3)} -> ${m.file}@${m.pos.toFixed(3)} playing ${m.playing}` }); } st = m; } };
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pinger = setInterval(() => { const c = now(); pend.set(++id, c); ws.send(JSON.stringify({ t: "ping", id, c })); }, 500);

  const errs = []; const end = now() + SECONDS * 1000;
  while (now() < end) {
    await sleep(50);
    const t = now();
    if (!st || off == null || !truth.playing || !st.playing || t - truth.changeAt < 3000) continue;
    if (st.file.replace(/\.[^.]+$/, "") !== truth.file.replace(/\.[^.]+$/, "")) continue;
    errs.push((st.pos + (t + off - st.at) / 1000 - tpos()) * 1000);
  }
  clearInterval(pinger);
  // an epoch change is "false" when the show did not seek/start/stop/pause within 2.5 s of it
  // (the truth feed and the server see a real change at slightly different times)
  const falseJumps = jumps.filter((j) => !changes.some((c) => Math.abs(c - j.t) < 2500)).length;
  if (process.env.RJ_DEBUG) for (const j of jumps) console.log(`[${mode}] t=${((j.t - t0) / 1000).toFixed(1)}s ${j.d}${changes.some((c) => Math.abs(c - j.t) < 2500) ? "" : "  FALSE"}`);
  let status = null; try { status = await (await fetch(`http://127.0.0.1:${HTTP}/status.json`)).json(); } catch (e) {}
  ws.close(); tw.close(); A.close(); B.close(); sim.kill("SIGTERM"); server.kill("SIGTERM"); fs.unlinkSync(conf);
  await sleep(300);
  const abs = errs.map(Math.abs).sort((a, b) => a - b), q = (p) => abs.length ? abs[Math.min(abs.length - 1, Math.floor(p * abs.length))] : NaN;
  return { mode, n: errs.length, p50: q(0.5), p95: q(0.95), max: abs[abs.length - 1], falseJumps, epochs, relay: status && status.relay };
}

(async () => {
  const out = [];
  for (const [i, m] of MODES.split(",").entries()) if (!ONLY || ONLY === m) out.push(await runMode(m, BASE + i * 10));
  console.log(`\nserver timeline vs ground truth, ${SECONDS} s per mode, ${JITTER ? "simulated Wi-Fi jitter/bursts/1.2 s holds/1 % loss" : "no jitter"}`);
  console.log("mode  samples  |err| p50   p95    max (ms)  false re-anchors (epoch changes while the show ran)");
  for (const r of out) console.log(`${r.mode.padEnd(5)} ${String(r.n).padStart(7)}  ${r.p50.toFixed(1).padStart(8)} ${r.p95.toFixed(1).padStart(6)} ${r.max.toFixed(1).padStart(6)}   ${r.falseJumps}`);
  for (const r of out) if (r.relay) console.log(`${r.mode} relay: proto ${r.relay.proto} lost ${r.relay.lost} reordered ${r.relay.reordered} dup ${r.relay.duplicates} stale ${r.relay.stale} clock ${JSON.stringify(r.relay.clock)} timeline ${JSON.stringify(r.relay.timeline)}`);
  let ok = true;
  const v1 = out.find((r) => r.mode === "v1"), v2 = out.find((r) => r.mode === "v2");
  if (v2) {
    if (!(v2.n > 300)) { ok = false; console.log("FAIL: too few v2 samples"); }
    if (!v2.relay || v2.relay.proto !== 2 || !v2.relay.clock.synced) { ok = false; console.log("FAIL: v2 not active / clock not synced"); }
    if (JITTER && !(v2.p95 < 15)) { ok = false; console.log("FAIL: v2 p95 >= 15 ms"); }
    if (JITTER && v2.falseJumps > 0) { ok = false; console.log("FAIL: v2 false re-anchors"); }
  }
  if (v1 && v2 && JITTER && !(v2.p95 < v1.p95)) { ok = false; console.log("FAIL: v2 not better than v1"); }
  const w3 = out.find((r) => r.mode === "v2w3");
  if (v2 && w3 && +QUANT && !(v2.p95 <= w3.p95 + 0.3)) { ok = false; console.log("FAIL: 30 s window not better than the 0.5.0 3 s window on a quantised source"); }
  if (v1 && (!v1.relay || v1.relay.proto !== 1)) { ok = false; console.log("FAIL: v1 compatibility (plugin forced to v1 not accepted)"); }
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL");
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
