#!/usr/bin/env node
// Real-world measurement: headless Chrome "phones" playing the real <audio> from a real fppd
// (FPP 9.5.3 in Docker) vs the position fppd itself reports over MultiSync.
//
// Truth = the raw MultiSync media-sync callbacks fppd hands the plugin (about 100/s on 9.5).
// fppd reports position in audio-buffer steps (~46 ms), so truth(t) is the least-squares line
// through the callbacks within +-2.5 s of t (de-staircased; fppd's own best estimate).
// Every phone samples (wall time, audio.currentTime) every 50 ms; wall clocks are shared
// (same host), the plugin's status.json "s" maps its monotonic clock to wall time.
//
//   node measure.js [--fpp http://127.0.0.1:8080] [--plugin http://127.0.0.1:8099] [--out results]
"use strict";
const fs = require("fs"), path = require("path");
const { chromium } = require("playwright-core");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const FPP = arg("fpp", "http://127.0.0.1:8080"), PLUGIN = arg("plugin", "http://127.0.0.1:8099");
// --phones URL: where the phones go (e.g. the HA add-on over https). Truth still comes
// from fppd's raw callbacks via the plugin, so the add-on is measured independently.
const PHONES = arg("phones", PLUGIN), LOAD_URL = arg("load-url", PLUGIN);
const OUT = path.resolve(arg("out", path.join(__dirname, "results")));
const SHOTS = path.resolve(arg("shots", __dirname));
const CHROME = arg("chrome", process.env.CHROME || "/usr/bin/google-chrome");
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wall = () => performance.timeOrigin + performance.now();
const jget = async (u) => (await fetch(u)).json();
const events = [];           // {t(wall ms), what}
const ev = (what) => { events.push({ t: wall(), what }); console.log(`[${((wall() - T0) / 1000).toFixed(1).padStart(6)} s] ${what}`); };
let T0 = wall();
let loadStart = 0, loadEnd = 0, loadResult = null;

// ---- server clock mapping + raw callback collection
let clockPairs = [];         // wall - serverMs
async function mapClock() {
  const a = wall(); const j = await jget(PLUGIN + "/status.json"); const b = wall();
  clockPairs.push((a + b) / 2 - j.state.s);
}
const rawCb = new Map();     // at(server ms) -> seconds   (media only)
async function pullCallbacks() {
  const r = await jget(PLUGIN + "/debug/callbacks.json?n=6000");
  for (const [src, at, sec] of r) if (src === "m") rawCb.set(at, sec);
}

// ---- truth(t): local line fit through raw callbacks
let truthPts = null, truthTs = null;
function buildTruth() {
  const off = median(clockPairs);
  const pts = [...rawCb.entries()].sort((a, b) => a[0] - b[0]).map(([at, sec]) => [at + off, sec]);
  truthPts = pts; truthTs = pts.map((p) => p[0]);
}
function lowerBound(arr, x) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; } return lo; }
// returns fppd's position (s) at wall time t, or null if fppd wasn't reporting around t.
// Window = +-W around t, but cut at discontinuities (track change / jump / stop), so right
// after a jump the truth comes from the new segment only (one-sided, slope-constrained if short).
function truth(t, W = 2000) {
  const idx = lowerBound(truthTs, t);
  const cont = (i, j) => Math.abs((truthPts[j][1] - truthPts[i][1]) * 1000 - (truthPts[j][0] - truthPts[i][0])) <= 150 && Math.abs(truthPts[j][0] - truthPts[i][0]) < 400;
  if (idx >= truthPts.length || idx === 0) return null;
  // nearest callback must be close in time (fppd actually reporting)
  if (Math.min(Math.abs(truthTs[idx] - t), Math.abs(truthTs[idx - 1] - t)) > 150) return null;
  let lo = idx, hi = idx;
  while (lo > 0 && truthTs[lo - 1] > t - W && cont(lo - 1, lo)) lo--;
  while (hi < truthPts.length - 1 && truthTs[hi + 1] < t + W && cont(hi, hi + 1)) hi++;
  const n = hi - lo + 1; if (n < 12) return null;
  const span = truthTs[hi] - truthTs[lo];
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = lo; i <= hi; i++) { const x = (truthPts[i][0] - t) / 1000, y = truthPts[i][1]; sx += x; sy += y; sxx += x * x; sxy += x * y; }
  if (span >= 1500) { const d = n * sxx - sx * sx; const b = (n * sxy - sx * sy) / d; return (sy - b * sx) / n; }
  return (sy - sx) / n;   // slope fixed at 1
}
function median(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; }
function pct(a, p) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; }

// ---- phones
const CLIENT_JS = `
(() => {
  window.__samples = [];
  setInterval(() => {
    const p = window.phonesync; if (!p) return;
    const a = p.audio, c = p.client;
    window.__samples.push([performance.timeOrigin + performance.now(), a.currentTime, c.userOffsetSec + c.globalOffsetSec,
      a.paused ? 1 : 0, a.seeking ? 1 : 0, a.playbackRate, c.stats.seeks, c.stats.reconnects, c.showPosition(), (a.currentSrc && c.loadedFile && decodeURIComponent(a.currentSrc).endsWith('/audio/' + c.loadedFile) && c.lastSeekAt > -1e8) ? 1 : 0, a.currentTime]);
  }, 50);
})();`;

async function phone(browser, name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`[${name}] pageerror ${e}`));
  await page.addInitScript(CLIENT_JS);
  await page.goto(PHONES + "/");
  await page.click("#go");
  const ph = { name, ctx, page, joinedAt: wall(), pulled: [], seekLog: [] };
  return ph;
}
async function drain(ph) {   // move samples out of the page to keep it light
  const s = await ph.page.evaluate(() => window.__samples.splice(0));
  ph.pulled.push(...s);
}

(async () => {
  console.log(`measure: fpp=${FPP} plugin=${PLUGIN} phones=${PHONES}`);
  const browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox", "--use-fake-ui-for-media-stream"] });

  // clock map + callback pulling in the background
  for (let i = 0; i < 10; i++) { await mapClock(); await sleep(50); }
  let running = true;
  const bg = (async () => { while (running) { try { await mapClock(); await pullCallbacks(); } catch (e) { console.log("bg", e.message); } await sleep(2500); } })();
  const fppStatus = [];  // cross-check from fppd's HTTP status
  const bg2 = (async () => { while (running) { try { const a = wall(); const j = await jget(FPP + "/api/fppd/status"); const b = wall(); fppStatus.push([(a + b) / 2, j.current_song, j.milliseconds_elapsed, j.status_name]); } catch (e) {} await sleep(250); } })();

  // make sure it's playing, on repeat
  const st0 = await jget(FPP + "/api/fppd/status");
  if (st0.status_name !== "playing") { await fetch(FPP + "/api/command/Start%20Playlist/phonesync-demo/true/false"); }
  T0 = wall();
  ev("measurement start");
  const phones = {};
  const join = async (n) => { phones[n] = await phone(browser, n); ev(`${n} joined (page opened, tapped Listen)`); };
  const DUR = parseInt(arg("seconds", "130"), 10);
  const sched = [
    [2, async () => { await join("phone1"); await join("phone2"); }],
    [22, async () => { await join("phone3"); }],                       // mid-song join
    [30, async () => { await join("phone4"); }],
    [36, async () => { ev("phone2 goes offline 4 s (Wi-Fi dropout)"); await phones.phone2.ctx.setOffline(true); await sleep(4000); await phones.phone2.ctx.setOffline(false); ev("phone2 back online"); }],
    [55, async () => { ev("FPP: Next Playlist Item (forced track jump)"); await fetch(FPP + "/api/command/Next%20Playlist%20Item"); }],
    [75, async () => { ev("FPP: stop playlist"); await fetch(FPP + "/api/playlists/stop"); }],
    [83, async () => { ev("FPP: start playlist again"); await fetch(FPP + "/api/command/Start%20Playlist/phonesync-demo/true/false"); }],
    [92, async () => {
      ev("load: +150 WebSocket clients, all downloading the song at once, for 20 s");
      loadStart = wall();
      const { execFile } = require("child_process");
      await new Promise((res) => execFile("node", [path.join(__dirname, "ws-load.js"), "150", "20", "--plugin", LOAD_URL], { env: process.env, timeout: 120000 }, (err, out) => { loadResult = err ? { error: String(err) } : JSON.parse(out.trim().split("\n").pop()); res(); }));
      loadEnd = wall(); ev("load finished");
    }],
    [50, async () => {
      ev("status-page screenshots");
      try {
        const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 } });
        const pg = await ctx.newPage();
        await pg.goto(FPP + "/plugin.php?plugin=fpp-phone-sync&page=status.php&nopage=1", { waitUntil: "load" });
        await pg.waitForFunction(() => /phones connected/.test(document.body.innerText), { timeout: 8000 }).catch(() => {});
        await pg.screenshot({ path: path.join(SHOTS, "screenshot-plugin-status.png") });
        await pg.goto(FPP + "/plugin.php?plugin=fpp-phone-sync&page=status.php", { waitUntil: "load" });
        await pg.waitForFunction(() => /phones connected|Phone Sync/.test(document.body.innerText), { timeout: 8000 }).catch(() => {});
        await sleep(500);
        await pg.screenshot({ path: path.join(SHOTS, "screenshot-plugin-status-in-fpp-ui.png") });
        await ctx.close();
      } catch (e) { console.log("status screenshot", e.message); }
    }],
    [100, async () => { ev("screenshot"); try { await phones.phone1.page.screenshot({ path: path.join(SHOTS, "screenshot-player.png") }); } catch (e) { console.log(e.message); } }],
  ];
  const fired = new Set();
  while ((wall() - T0) / 1000 < DUR) {
    const el = (wall() - T0) / 1000;
    sched.forEach(([at, fn], i) => { if (el >= at && !fired.has(i)) { fired.add(i); fn().catch((e) => console.log("sched err", e.message)); } });
    for (const p of Object.values(phones)) await drain(p).catch(() => {});
    await sleep(1000);
  }
  for (const p of Object.values(phones)) await drain(p).catch(() => {});
  for (const p of Object.values(phones)) p.seekLog = await p.page.evaluate(() => window.phonesync.client.seekLog.map((x) => [performance.timeOrigin + x[0], x[1], x[2], x[3]])).catch(() => []);
  // final plugin status for rates
  const finalStatus = await jget(PLUGIN + "/status.json");
  await pullCallbacks();
  running = false; await bg; await bg2;
  buildTruth();
  fs.writeFileSync(path.join(OUT, "final-status.json"), JSON.stringify(finalStatus, null, 1));

  // ---- analysis
  const rows = [], perPhone = {};
  for (const p of Object.values(phones)) {
    const S = [];
    for (const [t, ct, off, paused, seeking, rate, seeks, recon, showPos, ready] of p.pulled) {
      const tr = truth(t);
      if (tr === null) continue;
      if (paused || seeking || !ready) continue;
      S.push({ t, err: (ct - off) - tr, eng: showPos == null ? null : showPos - tr, rate, seeks, recon });
    }
    perPhone[p.name] = S;
  }
  // disturbance times (wall) = events that disturb the show or the phone
  // fppd-side discontinuities seen in the raw callbacks: track changes, jumps, (re)starts
  const segStarts = [];
  for (let i = 1; i < truthPts.length; i++) {
    const dt = truthPts[i][0] - truthPts[i - 1][0], dp = (truthPts[i][1] - truthPts[i - 1][1]) * 1000;
    if (Math.abs(dp - dt) > 150 || dt > 400) segStarts.push({ t: truthPts[i][0], pos: truthPts[i][1], gap: dt > 400 });
  }
  for (const g of segStarts) events.push({ t: g.t, what: `fppd segment start at ${g.pos.toFixed(1)} s (track change / jump / (re)start)` });
  events.sort((a, b) => a.t - b.t);
  const dist = events.filter((e) => /Next Playlist|stop playlist|start playlist|goes offline|joined|segment start/.test(e.what)).map((e) => e.t);
  const p0 = Object.fromEntries(Object.values(phones).map((p) => [p.name, p.joinedAt + 1500]));
  const summary = { fpp: finalStatus.version, perPhone: {}, convergence: [], callbackRates: finalStatus.cbStats };
  const settledAfter = (S, t0, thr) => { // first time |err|<thr stays for 2 s after t0
    for (let i = 0; i < S.length; i++) {
      if (S[i].t < t0) continue;
      let j = i; while (j < S.length && S[j].t - S[i].t < 2000 && Math.abs(S[j].err) < thr) j++;
      if (j < S.length && S[j].t - S[i].t >= 2000) return (S[i].t - t0) / 1000;
    }
    return null;
  };
  for (const [n, S] of Object.entries(perPhone)) {
    // 300 ms before a detected segment start too: the change is reported a few ms after it happens
    const steady = S.filter((s) => !dist.some((d) => s.t >= d - 300 && s.t < d + 12000));
    const ab = steady.map((s) => Math.abs(s.err * 1000));
    summary.perPhone[n] = { samples: S.length, steadySamples: steady.length,
      steadyMedianAbsMs: +median(ab).toFixed(1), steadyP95AbsMs: +pct(ab, 0.95).toFixed(1), steadyP99AbsMs: +pct(ab, 0.99).toFixed(1),
      steadyMeanSignedMs: +(steady.reduce((a, s) => a + s.err * 1000, 0) / Math.max(1, steady.length)).toFixed(1),
      engineMedianAbsMs: +median(steady.filter((s) => s.eng != null).map((s) => Math.abs(s.eng * 1000))).toFixed(1),
      engineMeanSignedMs: +(steady.filter((s) => s.eng != null).reduce((a, s) => a + s.eng * 1000, 0) / Math.max(1, steady.filter((s) => s.eng != null).length)).toFixed(1),
      maxAbsMs: +Math.max(...ab, 0).toFixed(1), hardSeeks: S.length ? S[S.length - 1].seeks : 0, reconnects: S.length ? S[S.length - 1].recon : 0 };
    for (const e of events) if (/joined|back online|segment start/.test(e.what) && (!/joined/.test(e.what) || e.what.startsWith(n)) && (!/back online/.test(e.what) || n === "phone2") && !(/segment start/.test(e.what) && e.t < p0[n])) {
      summary.convergence.push({ phone: n, event: e.what, atS: +((e.t - T0) / 1000).toFixed(1), within50msS: settledAfter(S, e.t, 0.050), within20msS: settledAfter(S, e.t, 0.020) });
    }
  }
  // cross-check: fppd HTTP status vs raw callback line
  const x = [];
  for (const [t, song, ms, status] of fppStatus) { if (status !== "playing") continue; const tr = truth(t); if (tr !== null) x.push((ms / 1000 - tr) * 1000); }
  summary.fppdHttpStatusVsCallbackTruthMs = { n: x.length, medianMs: +median(x).toFixed(1), p5: +pct(x, 0.05).toFixed(1), p95: +pct(x, 0.95).toFixed(1) };
  summary.seeks = Object.fromEntries(Object.values(phones).map((p) => [p.name, p.seekLog.map((x) => ({ atS: +((x[0] - T0) / 1000).toFixed(2), reason: x[2], medianErrMsBefore: x[3] == null ? null : +(x[3] * 1000).toFixed(0) }))]));
  summary.load = loadResult;
  if (loadStart) {
    const inLoad = [];
    for (const [n, S] of Object.entries(perPhone)) for (const x of S) if (x.t >= loadStart + 3000 && x.t <= loadEnd && !dist.some((d) => x.t >= d && x.t < d + 8000)) inLoad.push(Math.abs(x.err * 1000));
    const gaps = []; for (let i = 1; i < truthPts.length; i++) if (truthPts[i][0] >= loadStart && truthPts[i][0] <= loadEnd) gaps.push(truthPts[i][0] - truthPts[i - 1][0]);
    summary.duringLoad = { phoneSamples: inLoad.length, medianAbsMs: +median(inLoad).toFixed(1), p95AbsMs: +pct(inLoad, 0.95).toFixed(1), p99AbsMs: +pct(inLoad, 0.99).toFixed(1),
      fppdCallbackGapMs: { n: gaps.length, p50: +median(gaps).toFixed(1), p99: +pct(gaps, 0.99).toFixed(1), max: +Math.max(...gaps).toFixed(1) } };
  }
  summary.events = events.map((e) => ({ atS: +((e.t - T0) / 1000).toFixed(1), what: e.what }));
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 1));
  // time series CSV for plotting
  const csv = ["phone,t_s,err_ms,rate,engine_err_ms"];
  for (const [n, S] of Object.entries(perPhone)) for (const s of S) csv.push(`${n},${((s.t - T0) / 1000).toFixed(3)},${(s.err * 1000).toFixed(2)},${s.rate.toFixed(4)},${s.eng == null ? '' : (s.eng * 1000).toFixed(2)}`);
  fs.writeFileSync(path.join(OUT, "timeseries.csv"), csv.join("\n"));
  console.log(JSON.stringify(summary, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
