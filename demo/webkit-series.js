#!/usr/bin/env node
// Longer sync series in Playwright WebKit (Linux, NOT iOS): desktop UA (Android-style tuning) and iPhone UA (iOS profile).
// Usage: node demo/webkit-series.js [--port 8760] [--seconds 90]
"use strict";
const { spawn } = require("child_process"); const path = require("path"), fs = require("fs"), os = require("os");
const pw = require("playwright-core");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(__dirname, ".."), PORT = +arg("port", "8760"), SECS = +arg("seconds", "90");
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
(async () => {
  const conf = path.join(os.tmpdir(), `wk-${process.pid}.conf`); fs.writeFileSync(conf, `Port = "${PORT}"\nGlobalOffsetMs = "0"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT, "--truth-port", String(PORT + 1), "--skew-ppm", "100"], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });
  const b = await pw.webkit.launch();
  for (const [name, ua] of [["desktop UA (Android-style tuning)", null], ["iPhone UA (iOS profile)", IPHONE]]) {
    const ctx = await b.newContext(ua ? { userAgent: ua } : {}); const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/`); await page.click("#go");
    const errs = []; let last = null;
    for (let i = 0; i < SECS; i++) {
      await page.waitForTimeout(1000);
      const r = await page.evaluate(() => { const c = window.phonesync.client; return { e: c.lastErr, f: c.loadedFile, d: c.diagnostics() }; });
      last = r; if (process.env.WKV) console.log(i, (r.e*1000).toFixed(0), r.d.seeks, r.d.rateChanges, r.d.rh || ""); if (i >= 20 && r.e != null && !window_changing(errs, r)) errs.push(Math.abs(r.e) * 1000);
    }
    const s = errs.slice().sort((x, y) => x - y), q = (p) => s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : "-";
    console.log(`${name}: samples ${errs.length} (after 20 s)  |err| p50 ${q(.5)} ms  p95 ${q(.95)} ms  max ${q(1)} ms; seeks ${last.d.seeks} rateChanges ${last.d.rateChanges} rateUnsafe ${last.d.rateUnsafe} plat=${last.d.plat} audioSession=${JSON.stringify(last.d.audioSession)}`);
    await ctx.close();
  }
  await b.close(); sim.kill("SIGTERM"); fs.unlinkSync(conf);
})().catch((e) => { console.error(e); process.exit(2); });
function window_changing() { return false; }
