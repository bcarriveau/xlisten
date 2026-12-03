#!/usr/bin/env node
// Real-browser smoke test of the phone page's players: desktop default (element), Android-Chrome
// auto-detect (Web Audio), both Web Audio output routes, decode-failure fallback, and recovery
// from a suspended AudioContext.  Starts harness/fpp-sim (the plugin serves the phone page),
// opens headless Chrome, taps "listen" and reads the engine state.
// Usage: node demo/browser-smoke.js [--chrome /usr/bin/google-chrome] [--port 8799]
"use strict";
const { spawn } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os");
const { chromium } = require("playwright-core");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(__dirname, ".."), PORT = +arg("port", "8799");
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36";
const FIREFOX_ANDROID = "Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const cases = [
  { name: "desktop default -> element", expect: { path: "element" } },
  { name: "Android Chrome default -> Web Audio, keep-alive route", ua: ANDROID, expect: { path: "webaudio", route: "keepalive", ms: true, elPlaying: true } },
  { name: "Android Chrome, ?route=stream", ua: ANDROID, query: "?route=stream", expect: { path: "webaudio", route: "stream", streamSignal: true, elPlaying: true } },
  { name: "Android Firefox default -> element", ua: FIREFOX_ANDROID, expect: { path: "element" } },
  { name: "iPhone Safari default -> element", ua: IPHONE, expect: { path: "element" } },
  { name: "Android Chrome, ?engine=element override", ua: ANDROID, query: "?engine=element", expect: { path: "element" } },
  { name: "Android Chrome, decode fails -> falls back to element", ua: ANDROID,
    init: () => { const o = AudioContext.prototype.decodeAudioData; AudioContext.prototype.decodeAudioData = function () { const e = new DOMException("Unable to decode audio data", "EncodingError"); return Promise.reject(e); }; },
    waitMs: 30000, expect: { path: "element", waFail: true } },
  { name: "Android Chrome, context suspended 4 s then recovers", ua: ANDROID, expect: { path: "webaudio" },
    during: async (page) => {
      await page.evaluate(() => window.phonesync.wap.ctx.suspend());
      await page.waitForTimeout(500);
      const mid = await page.evaluate(() => ({ state: window.phonesync.wap.ctx.state, stalled: window.phonesync.wap.stalled }));
      await page.waitForTimeout(3500);
      return { mid };
    }, recover: true },
];

(async () => {
  const conf = path.join(os.tmpdir(), `smoke-${process.pid}.conf`);
  fs.writeFileSync(conf, `Port = "${PORT}"\nGlobalOffsetMs = "0"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT,
    "--truth-port", String(PORT + 1), "--skew-ppm", "300"], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });
  // --browser webkit: Playwright's WebKit (Linux/GStreamer; NOT iOS) runs only the element-engine cases
  const wk = arg("browser", "") === "webkit";
  const browser = wk ? await require("playwright-core").webkit.launch()
    : await chromium.launch({ executablePath: arg("chrome", "/usr/bin/google-chrome"), args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
  let ok = true;
  const only = arg("only", "");
  for (const cs of cases) {
    if (only && !cs.name.includes(only)) continue;
    if (wk && (cs.expect.path !== "element" || cs.init)) continue;
    const ctx = await browser.newContext(cs.ua ? { userAgent: cs.ua } : {});
    const page = await ctx.newPage();
    if (cs.init) await page.addInitScript(cs.init);
    await page.goto(`http://127.0.0.1:${PORT}/${cs.query || ""}`);
    await page.click("#go");
    await page.waitForTimeout(cs.waitMs || 14000);
    let extra = {};
    if (cs.during) extra = await cs.during(page);
    if (cs.expect.streamSignal) {  // does the MediaStream carry the show audio?
      extra.peak = await page.evaluate(async () => {
        const w = window.phonesync.wap, c2 = new AudioContext(), src = c2.createMediaStreamSource(w._dest.stream), an = c2.createAnalyser();
        src.connect(an); const buf = new Float32Array(an.fftSize); let peak = 0;
        for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 100)); an.getFloatTimeDomainData(buf); for (const x of buf) peak = Math.max(peak, Math.abs(x)); }
        return peak;
      });
    }
    // median of a few samples (a single instant can catch a rate nudge or seek in flight)
    const samples = [];
    for (let i = 0; i < 7; i++) { samples.push(await page.evaluate(() => window.phonesync.client.lastErr)); await page.waitForTimeout(300); }
    const good = samples.filter((x) => x != null).map((x) => x * 1000).sort((x, y) => Math.abs(x) - Math.abs(y));
    const medErr = good.length ? good[Math.floor(good.length / 2)] : null;
    const r = await page.evaluate(() => {
      const c = window.phonesync.client, a = window.phonesync.audio, w = window.phonesync.wap;
      return { errMs: null, file: c.loadedFile, diag: c.diagnostics(),
        elPlaying: w ? !w.el.paused : null, ms: navigator.mediaSession && navigator.mediaSession.metadata ? navigator.mediaSession.metadata.title + " / " + navigator.mediaSession.metadata.album : null,
        waFail: localStorage.getItem("phonesync.waFail"), eng: document.getElementById("eng").textContent, mem: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null };
    });
    r.errMs = medErr;
    const e = cs.expect, why = [];
    if (r.diag.path !== e.path) why.push(`path ${r.diag.path} != ${e.path}`);
    if (e.route && r.diag.route !== e.route) why.push(`route ${r.diag.route}`);
    if (e.ms && !r.ms) why.push("no media session metadata");
    if (e.elPlaying && !r.elPlaying) why.push("keep-alive/stream element not playing");
    if (e.waFail && !r.waFail) why.push("waFail not remembered");
    if (e.streamSignal && !(extra.peak > 0.01)) why.push("stream carries no audio (peak " + extra.peak + ")");
    if (cs.recover && r.diag.stalls < 1) why.push("the suspension was never noticed");
    if (r.errMs == null || Math.abs(r.errMs) > 40) why.push("err " + r.errMs);
    if (!cs.recover && r.diag.reanchors) why.push("watchdog fired on a healthy phone: " + r.diag.wdWhy);
    if (cs.recover && r.diag.resumes < 1) why.push("no resume counted");
    console.log(`${why.length ? "FAIL" : "ok  "} ${cs.name}\n      path=${r.diag.path} route=${r.diag.route || "-"} clock=${r.diag.clock} err=${r.errMs == null ? "-" : r.errMs.toFixed(1)} ms ctx=${r.diag.ctxState || "-"} stalls=${r.diag.stalls || 0} resumes=${r.diag.resumes || 0} resyncs=${r.diag.resyncs}` +
      `${extra.peak != null ? " streamPeak=" + extra.peak.toFixed(2) : ""}${extra.mid ? " mid=" + JSON.stringify(extra.mid) : ""}${r.ms ? " session=\"" + r.ms + "\"" : ""} audLat=${r.diag.audLatMs}\n      ${r.eng}${why.length ? "\n      -> " + why.join("; ") : ""}`);
    if (why.length) ok = false;
    await ctx.close();
  }
  await browser.close(); sim.kill("SIGTERM"); fs.unlinkSync(conf);
  console.log(ok ? "RESULT: PASS" : "RESULT: FAIL"); process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
