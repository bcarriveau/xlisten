#!/usr/bin/env node
// Real-browser smoke test of both player paths (element / ?engine=webaudio):
// starts harness/fpp-sim (plugin serves the phone page), opens headless Chrome,
// taps "listen", and prints the engine's error, rate history and clock path.
// Usage: node demo/browser-smoke.js [--chrome /usr/bin/google-chrome] [--port 8799]
"use strict";
const { spawn } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os");
const { chromium } = require("playwright-core");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(__dirname, ".."), PORT = +arg("port", "8799");
(async () => {
  const conf = path.join(os.tmpdir(), `smoke-${process.pid}.conf`);
  fs.writeFileSync(conf, `Port = "${PORT}"\nGlobalOffsetMs = "0"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT,
    "--truth-port", String(PORT + 1), "--skew-ppm", "300"], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });
  const browser = await chromium.launch({ executablePath: arg("chrome", "/usr/bin/google-chrome"), args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
  let ok = true;
  for (const engine of ["element", "webaudio"]) {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/?engine=${engine}`);
    await page.click("#go");
    await page.waitForTimeout(20000);
    const r = await page.evaluate(() => {
      const c = window.phonesync.client, a = window.phonesync.audio;
      return { errMs: c.lastErr == null ? null : c.lastErr * 1000, file: c.loadedFile, paused: a.paused, diag: c.diagnostics(), seeks: c.stats.seeks, stat: document.getElementById("stat").textContent };
    });
    console.log(`--- ${engine}\n${JSON.stringify(r, null, 1)}`);
    if (r.errMs == null || Math.abs(r.errMs) > 30 || r.diag.path !== engine) { ok = false; console.log("FAIL " + engine); }
    await page.close();
  }
  await browser.close(); sim.kill("SIGTERM"); fs.unlinkSync(conf);
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL"); process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
