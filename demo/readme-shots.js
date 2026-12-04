#!/usr/bin/env node
// Regenerates docs/images/*.png for the README: harness/fpp-sim (simulated FPP) + headless phones.
// Simulated show/phones; real page code. Usage: NODE_PATH=demo/node_modules node demo/readme-shots.js
"use strict";
const { spawn } = require("child_process"); const path = require("path"), fs = require("fs"), os = require("os");
const { chromium } = require("playwright-core");
const ROOT = path.resolve(__dirname, ".."), PORT = 8850, OUT = path.join(ROOT, "docs/images");
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const conf = path.join(os.tmpdir(), `shots-${process.pid}.conf`); fs.writeFileSync(conf, `Port = "${PORT}"\nGlobalOffsetMs = "0"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT, "--truth-port", String(PORT + 1), "--skew-ppm", "100"], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });
  const live = spawn("node", [path.join(ROOT, "demo/live-phones.js"), `ws://127.0.0.1:${PORT}/ws`, "2"], { stdio: "ignore" });
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
  const mk = async (ua, q) => {
    const ctx = await b.newContext({ userAgent: ua, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage(); await page.goto(`http://127.0.0.1:${PORT}/${q || ""}`); await page.click("#go"); return page;
  };
  const android = await mk(ANDROID), iphone = await mk(IPHONE);
  await sleep(30000);
  // shoot only when every phone is locked (the sim's tracks are short, so wait out track changes)
  let good = 0;
  for (let i = 0; i < 240 && good < 4; i++) {
    const j = await (await fetch(`http://127.0.0.1:${PORT}/status.json`)).json();
    const ph = j.phones || [];
    good = ph.length >= 4 && ph.every((x) => x.errMs != null && Math.abs(x.errMs) < 15) ? good + 1 : 0;
    await sleep(500);
  }
  console.log("locked polls:", good);
  const phoneShot = async (page, name, fn) => { if (fn) await fn(page); await page.screenshot({ path: path.join(OUT, name), fullPage: true }); };
  await phoneShot(android, "player-android-webaudio.png");
  await phoneShot(iphone, "player-iphone-element.png");
  const st = await b.newContext({ viewport: { width: 1000, height: 900 } }); const sp = await st.newPage();
  await sp.goto(`http://127.0.0.1:${PORT}/status.html`); await sleep(2500);
  await sp.screenshot({ path: path.join(OUT, "status-page.png"), fullPage: true });
  await phoneShot(android, "player-timing-panel.png", async (p) => { await p.evaluate(() => window.scrollTo(0, 0)); });
  await b.close(); live.kill("SIGTERM"); sim.kill("SIGTERM"); fs.unlinkSync(conf);
})().catch((e) => { console.error(e); process.exit(2); });
