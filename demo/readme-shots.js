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
  const b = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
  const mk = async (ua, q) => {
    const ctx = await b.newContext({ userAgent: ua, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage(); await page.goto(`http://127.0.0.1:${PORT}/${q || ""}`); await page.click("#go"); return page;
  };
  const android = await mk(ANDROID), iphone = await mk(IPHONE);
  await android.locator("#btdialog").screenshot({path:path.join(OUT,"quick-listen.png")});
  await android.click("#btdismiss");
  const samsung = await mk(ANDROID+" SamsungBrowser/30.0");
  await samsung.locator("#chromedialog").screenshot({path:path.join(OUT,"chrome-recommendation.png")});
  await samsung.close();
  await android.locator("#calquickbox").screenshot({path:path.join(OUT,"quick-ready.png")});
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
  // ---- Guided Auto-sync cards -------------------------------------------------------------------------------------------
  const calShot = async (page, name) => { await page.evaluate(() => { document.getElementById("calbeta").open = true; }); await sleep(400); await page.locator("#cal").screenshot({ path: path.join(OUT, name) }); };
  // (a) a first visit: step 1 not done, step 2 locked (the real page, no simulated room)
  await android.locator("#calprecision summary").click(); await calShot(android, "autosync-steps-first-visit.png");
  // (b) + (c): the real flow in a simulated room (the page's own Auto-sync code; the room adds 38 ms for the phone speaker, 332 ms for "Bluetooth")
  {
    const ctx = await b.newContext({ userAgent: ANDROID, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["microphone"] });
    await ctx.addInitScript((r) => { window.__xlSimRoom = r; }, { extraDelayMs: 38, micDelayMs: 0, noise: 0.01, gain: 0.5, capTs: true, routeJumpMs: -280 });
    const page = await ctx.newPage(); await page.goto(`http://127.0.0.1:${PORT}/`); await page.click("#go"); await sleep(7000);
    await page.evaluate(() => { document.getElementById("calbeta").open = true; });
    await page.evaluate(()=>{document.getElementById("calprecision").open=true;}); await page.click("#calmicbtn"); await page.waitForFunction(() => window.__xlLastCal, null, { timeout: 150000 });
    await page.evaluate(() => { window.__xlLastCal = null; }); await calShot(page, "autosync-step1-done.png");
    await page.evaluate(() => { window.__xlSimRoom.extraDelayMs = 332; const w = window.phonesync.wap; w.preMicClaim = () => ({ ms: 150, n: 60, rangeMs: 6, stable: true, src: "playback" }); w.freshClaim = () => ({ ms: 152, n: 30, rangeMs: 6 }); });
    for (let k = 0; k < 4; k++) {   // the simulated room is noisy now and then (two other phones play beside it): try again, as a visitor would
      await page.evaluate(() => { window.__xlLastCal = null; });
      await page.click("#calgo"); await page.waitForFunction(() => window.__xlLastCal, null, { timeout: 150000 });
      const r = await page.evaluate(() => ({ ok: window.__xlLastCal.ok, applied: !!window.__xlLastCal.applied, t: document.getElementById("cal2st").textContent }));
      console.log("step 2:", JSON.stringify(r)); if (r.applied) break;
    }
    await page.waitForTimeout(4500); // allow the confirmation countdown to settle
    await calShot(page, "autosync-step2-result.png");
    await ctx.close();
  }
  await b.close(); live.kill("SIGTERM"); sim.kill("SIGTERM"); fs.unlinkSync(conf);
})().catch((e) => { console.error(e); process.exit(2); });
