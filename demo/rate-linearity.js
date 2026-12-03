#!/usr/bin/env node
// Does the browser honour small playbackRate changes linearly?  Plays a track from the harness server,
// steps playbackRate through 1.000/1.0005/1.003/1.01/0.99 with preservesPitch true and false and reports
// (media seconds advanced) / (wall seconds) for each step.  Runs in Chromium and, if installed, WebKit.
// NOTE: Playwright's WebKit on Linux is GStreamer-based; iOS Safari uses AVFoundation. Same engine family, different media backend.
// Usage: node demo/rate-linearity.js [--port 8899]
"use strict";
const { spawn } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os");
const pw = require("playwright-core");
const ROOT = path.resolve(__dirname, ".."), PORT = process.argv.includes("--port") ? +process.argv[process.argv.indexOf("--port") + 1] : 8899;
(async () => {
  const conf = path.join(os.tmpdir(), `rate-${process.pid}.conf`);
  fs.writeFileSync(conf, `Port = "${PORT}"\nGlobalOffsetMs = "0"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT, "--truth-port", String(PORT + 1)], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });
  for (const [name, bt, args] of [["chromium", pw.chromium, { executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] }], ["webkit", pw.webkit, {}]]) {
    let b; try { b = await bt.launch(args); } catch (e) { console.log(`${name}: not available (${String(e).split("\n")[0]})`); continue; }
    const page = await b.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/qr.html`);
    const out = await page.evaluate(async () => {
      const a = new Audio("/audio/song-a.mp3"); a.preload = "auto"; const res = [];
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      try { await a.play(); } catch (e) { return { error: "play() failed: " + e }; }
      await sleep(1500);
      for (const pp of [false, true]) {
        a.preservesPitch = pp; a.webkitPreservesPitch = pp;
        for (const r of [1.0, 1.0005, 1.003, 1.01, 0.99]) {
          if (a.currentTime > 25) a.currentTime = 2;
          a.playbackRate = r; await sleep(600);
          const t0 = a.currentTime, w0 = performance.now(); await sleep(6000);
          const dt = a.currentTime - t0, dw = (performance.now() - w0) / 1000;
          res.push({ pp, set: r, measured: +(dt / dw).toFixed(5), deviationMs: +((dt - dw * r) * 1000).toFixed(0) });
        }
      }
      return { res, ua: navigator.userAgent, granularity: await (async () => { const s = new Set(); const t = performance.now(); while (performance.now() - t < 1000) { s.add(a.currentTime); await new Promise(requestAnimationFrame); } const v = [...s].sort((x, y) => x - y); const d = v.slice(1).map((x, i) => x - v[i]).filter((x) => x > 0); return { distinct: v.length, minStepMs: d.length ? +(Math.min(...d) * 1000).toFixed(1) : null }; })() };
    });
    console.log(`--- ${name}: ${out.ua || ""}`);
    if (out.error) console.log("   " + out.error); else {
      for (const r of out.res) console.log(`   preservesPitch=${String(r.pp).padEnd(5)} set ${r.set.toFixed(4)}  measured ${r.measured.toFixed(5)}  off by ${String(r.deviationMs).padStart(5)} ms over 6 s`);
      console.log(`   currentTime reads in 1 s of animation frames: ${out.granularity.distinct} distinct values, smallest step ${out.granularity.minStepMs} ms`);
    }
    await b.close();
  }
  sim.kill("SIGTERM"); fs.unlinkSync(conf);
})().catch((e) => { console.error(e); process.exit(2); });
