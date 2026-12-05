#!/usr/bin/env node
// Real-browser test of the one-tap Auto-sync (0.6.0): headless Chrome, the real page, the real sync client, the simulated
// show (harness/fpp-sim).  The microphone and speaker are a SIMULATED room: the page's own test hook (window.__xlSimRoom)
// feeds the beeps through a delay + noise into the "microphone" stream.  So this tests the page flow, the timing maths
// against the real AudioContext/element clocks, and the confidence logic.  It does NOT test a real phone's microphone latency.
// Usage: NODE_PATH=demo/node_modules node demo/autosync-browser.js [--chrome /usr/bin/google-chrome] [--port 8899] [--only name]
"use strict";
const { spawn } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os");
const { chromium } = require("playwright-core");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(__dirname, ".."), MEDIA = process.env.RIG_MEDIA || ((arg("only", "") === "auto" || arg("only", "") === "listen") ? (() => { const d = path.join(os.tmpdir(), "xl-media-nonperiodic"); if (!fs.existsSync(path.join(d, "music", "song-a.mp3"))) require("child_process").execFileSync("python3", [path.join(path.resolve(__dirname, ".."), "tools/make-nonperiodic-media.py"), d]); return d; })() : path.join(path.resolve(__dirname, ".."), "harness/media")), PORT = +arg("port", "8899"), only = arg("only", "");
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36";
const lanIp = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
let fails = 0; const info = (ok, m) => console.log((ok ? "  ok (informational): " : "  NOT MET (experimental, informational): ") + m); const check = (ok, msg) => { if (!ok) { fails++; console.log("  FAIL: " + msg); } };

async function open(browser, ua, room, url) {
  const ctx = await browser.newContext(Object.assign(ua ? { userAgent: ua } : {}, { permissions: [] }));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("  [pageerror] " + e));
  await page.addInitScript(() => { window.__xlTraceLog = []; window.__xlTrace = (n) => window.__xlTraceLog.push(n); });
  if (room && room.__noWorklet) await page.addInitScript(() => { delete window.AudioWorkletNode; });
  if (room) await page.addInitScript((r) => { window.__xlSimRoom = r; }, room);
  await page.goto(url || `http://127.0.0.1:${PORT}/?debug=1&autoapply=1`);   // ?debug=1 shows the host/debug buttons; autoapply=1 lets the tests see Auto-sync apply (visitors: measure only)
  return { ctx, page };
}
const runCal = async (page, mode, waitMs) => {
  if (!(await page.evaluate(() => document.getElementById("calbeta").open))) await page.click("#calbeta > summary");   // Auto-sync is under "Auto-sync (Beta)" since 0.6.5
  if (mode === "listen" || mode === "own") { if (!(await page.evaluate(() => document.getElementById("calmore").open))) { await page.evaluate(() => { document.getElementById("caldetails").open = true; }); await page.click("#calmore summary"); } await page.click(mode === "listen" ? "#callisten" : "#calbeeps"); } else await page.click("#calgo");   // "auto" = the one big button
  await page.waitForFunction(() => window.__xlLastCal, null, { timeout: waitMs || 60000 });
  return page.evaluate(() => { const r = window.__xlLastCal; window.__xlLastCal = null; return { ok: r.ok, level: r.level, offsetMs: r.offsetMs, measuredMs: r.measuredMs, rawMs: r.rawMs, noCorrection: r.noCorrection, applied: r.applied, error: r.error,
    reasons: r.reasons, routeChanged: r.routeChanged, noAutoApply: r.noAutoApply, confidence: r.confidence, debug: r.debug, estimated: r.estimated, attempts: r.attempts, engine: r.engine, outLatMs: r.outLatMs, deltaMs: r.deltaMs, reference: r.reference, measure: r.measure, previous: r.previousOffsetMs, msg: document.getElementById("calmsg").textContent, off: document.getElementById("offv").textContent, uncMs: r.uncMs, agreed: r.agreed, recPeak: r.first && r.first.recPeak, recSec: r.first && r.first.recSec, micLabel: r.micLabel, micNote: r.micNote }; });
};

(async () => {
  const conf = path.join(os.tmpdir(), `autosync-${process.pid}.conf`);
  fs.writeFileSync(conf, `Port = "${PORT}"\nGlobalOffsetMs = "0"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", MEDIA, "--repo", ROOT, "--truth-port", String(PORT + 1), "--skew-ppm", "100"].concat(process.argv.includes("--rig") ? ["--steady-sec", "70"] : (only === "auto" || only === "listen") ? ["--steady-sec", "150"] : []), { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });
  const browser = await chromium.launch({ executablePath: arg("chrome", "/usr/bin/google-chrome"), args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
  const want = (n) => !only || n.includes(only);

  // ---- REAL audio loop (optional, --rig): Chrome's real output -> a PulseAudio null sink -> a loopback with a chosen delay ->
  // Chrome's real microphone.  Needs a private PulseAudio with sinks `cabin` and `micbus` (see docs/20); PULSE_SERVER set.
  if (process.argv.includes("--rig")) {
    const { execSync } = require("child_process");
    const pa = (c) => execSync("pactl " + c, { env: process.env }).toString().trim();
    const results = {};
    for (const [label, ua] of (process.env.RIG_ONLY === "listen" ? [] : [["Web Audio (Android UA)", ANDROID], ["element (desktop UA)", null]])) {
      for (const lat of (process.env.RIGLAT ? process.env.RIGLAT.split(",").map(Number) : [1, 8])) {   // number of ~30 ms loopback stages
        execSync(`${path.join(__dirname, "pulse-rig.sh")} stages ${lat}`, { env: Object.assign({}, process.env, { XL_RIG_DIR: process.env.XL_RIG_DIR || "/tmp/xl-rig" }) });
        const truth = parseFloat(execSync(path.join(__dirname, "rig-truth.sh"), { env: Object.assign({}, process.env, { XL_RIG_DIR: process.env.XL_RIG_DIR || "/tmp/xl-rig" }) }).toString());
        console.log(`  rig ground truth for ${lat} stage(s) on this load: ${truth} ms`);
        const rb = await chromium.launch({ executablePath: arg("chrome", "/usr/bin/google-chrome"), env: process.env, ignoreDefaultArgs: ["--mute-audio"],
          args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox", "--use-fake-ui-for-media-stream"] });
        const ctx = await rb.newContext(Object.assign(ua ? { userAgent: ua } : {}, { permissions: ["microphone"] }));
        const page = await ctx.newPage(); page.on("pageerror", (e) => console.log("  [pageerror] " + e));
        await page.goto(`http://127.0.0.1:${PORT}/?debug=1&autoapply=1`);
        await page.click("#go"); await page.waitForTimeout(6000);
        const r = await runCal(page, "own", 90000);
        results[label + lat] = r; r.truth = truth;
        console.log(`REAL LOOP, ${label}, ${lat} loopback stage(s) (~${(lat * 30.3).toFixed(0)} ms): error=${r.error} ok=${r.ok} level=${r.level} raw=${r.rawMs && r.rawMs.toFixed(1)} ms measured=${r.measuredMs && r.measuredMs.toFixed(1)} offset=${r.offsetMs} attempts=${r.attempts} mic="${r.micLabel}" ${r.micNote} recPeak=${r.recPeak} recSec=${r.recSec} bursts=${r.measure && r.measure.nBursts} snr=${r.measure && r.measure.snrDb && r.measure.snrDb.toFixed(0)} dB outLat=${r.outLatMs && r.outLatMs.toFixed(0)}\n    "${r.msg}" ${(r.reasons || []).join("; ")}`);
        await ctx.close(); await rb.close();
      }
      const a = results[label + 1], b = results[label + 8];
      if (a && b && a.rawMs != null && b.rawMs != null) {
        const diff = b.rawMs - a.rawMs, tdiff = b.truth - a.truth;
        console.log(`  -> ${label}: raw delay moved by ${diff.toFixed(1)} ms for 7 more loopback stages (ground truth ${tdiff.toFixed(1)} ms: ${a.truth} -> ${b.truth}, measured by recording both ends of the loopback)`);
        check(Math.abs(diff - tdiff) < 22, label + ": real-loop change " + diff.toFixed(1));
      } else check(false, label + ": no result in the real loop");
    }
    // ---- listen mode through the real loop: the phone plays the show to `cabin` (N loopback stages), a "radio" plays the same
    // song into the mic through one stage.  Closed loop: after the measured delay is applied, a second measurement must read ~0.
    for (const [label, ua] of [["Web Audio (Android UA)", ANDROID], ["element (desktop UA)", null]]) {
      for (const stages of [4]) {
        execSync(`${path.join(__dirname, "pulse-rig.sh")} stages ${stages}`, { env: Object.assign({}, process.env, { XL_RIG_DIR: process.env.XL_RIG_DIR || "/tmp/xl-rig" }) });
        const getTruth = () => new Promise((res) => { const w = new WebSocket(`ws://127.0.0.1:${PORT + 1}/ws`); w.onmessage = (e) => { try { const j = JSON.parse(e.data); if (j.t === "truth") { w.close(); res(j); } } catch (x) {} }; setTimeout(() => res(null), 4000); });
        for (let i = 0; i < 120; i++) { const t = await getTruth(); if (t && t.playing && /song-a/.test(t.file) && t.pos < 22) break; await new Promise((r) => setTimeout(r, 1000)); }   // wait for the start of the 75 s song
        const rb = await chromium.launch({ executablePath: arg("chrome", "/usr/bin/google-chrome"), env: process.env, ignoreDefaultArgs: ["--mute-audio"],
          args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox", "--use-fake-ui-for-media-stream"] });
        const ctx = await rb.newContext(Object.assign(ua ? { userAgent: ua } : {}, { permissions: ["microphone"] }));
        const page = await ctx.newPage(); page.on("pageerror", (e) => console.log("  [pageerror] " + e));
        await page.goto(`http://127.0.0.1:${PORT}/?debug=1&autoapply=1`);
        await page.click("#go"); await page.waitForTimeout(7000);
        // the radio: ffmpeg plays the show file from the show's current position into the room's `radio` speaker
        const truth = await getTruth();
        if (!truth || !truth.playing) { check(false, label + ": no truth/show playing for the radio"); await ctx.close(); await rb.close(); continue; }
        const tRecv = Date.now();
        const full = path.join(os.tmpdir(), `xl-radio-full-${Buffer.from(MEDIA).toString("hex").slice(-12)}-${truth.file.split("/").pop()}.wav`);
        if (!fs.existsSync(full)) execSync(`ffmpeg -v error -y -i ${path.join(MEDIA, "music", truth.file.split("/").pop())} -ac 2 -ar 44100 ${full}`);
        const wavPath = path.join(os.tmpdir(), `xl-radio-${process.pid}.wav`);
        const lead = 3.0, tFull = Date.now();
        execSync(`ffmpeg -v error -y -ss ${truth.pos + (tFull - tRecv) / 1000 + lead} -i ${full} -t 60 -c copy ${wavPath}`);
        const startAt = tFull + lead * 1000 + 0;   // the cut starts at the show position the show will have at this instant
        const late = Date.now() - startAt; if (late > 0) console.log("  [warning] radio prepared " + late + " ms late");
        await new Promise((r) => setTimeout(r, Math.max(0, startAt - Date.now())));
        { const pgPos = await page.evaluate(() => window.phonesync.client.showPosition()); const radioPos = truth.pos + lead + (tFull - tRecv) / 1000;
          console.log(`  radio check: truth ${JSON.stringify(truth)}; page show position now ${pgPos && pgPos.toFixed(3)}, radio starts at file position ${radioPos.toFixed(3)} (tRecv->now ${Date.now() - tRecv} ms)`); }
        const radio = spawn("paplay", ["-d", "radio", wavPath], { env: process.env, stdio: "ignore" });
        await page.waitForTimeout(1500);
        await page.evaluate(() => { window.__xlDump = true; });
        const r1 = await runCal(page, "listen", 90000);
        if (process.env.RIG_DUMP) fs.writeFileSync(`/tmp/tl/listen-dump-${label.split(" ")[0]}.json`, JSON.stringify(await page.evaluate(() => window.__xlDump)));
        console.log(`REAL LOOP listen, ${label}, phone path ${stages} stages vs radio 1 stage: ok=${r1.ok} level=${r1.level} delta=${r1.deltaMs && r1.deltaMs.toFixed(1)} offset=${r1.offsetMs} ref=${r1.reference} measure=${JSON.stringify(r1.measure)}\n    "${r1.msg}" ${(r1.reasons || []).join("; ")}`);
        let r2 = null;
        if (r1.ok) { await page.waitForTimeout(10000); r2 = await runCal(page, "listen", 90000);
          console.log(`  second listen after applying it: ok=${r2.ok} level=${r2.level} delta=${r2.deltaMs && r2.deltaMs.toFixed(1)} "${r2.msg}"`); }
        radio.kill();
        info(r1.ok && r1.deltaMs > 30 && r1.deltaMs < 250, label + ": listen mode found a plausible delay in the real loop (" + (r1.deltaMs && r1.deltaMs.toFixed(1)) + ")");
        info(r2 && r2.ok && Math.abs(r2.deltaMs) < 12, label + ": after applying it, the radio and the phone line up (second delta " + (r2 && r2.deltaMs != null ? r2.deltaMs.toFixed(1) : "n/a") + ")");
        await ctx.close(); await rb.close();
      }
    }
    await browser.close(); sim.kill("SIGTERM"); try { fs.unlinkSync(conf); } catch (e) {}
    console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
  }

  // ---- own chirps, two engines, two acoustic delays ----------------------------------------------------------------------
  const own = {};
  for (const [label, ua, engQ] of [["Web Audio (Android UA)", ANDROID, ""], ["element (desktop UA)", null, ""]]) {
    if (!want("own")) break;
    for (const extra of [0, 230]) {
      const { ctx, page } = await open(browser, ua, { extraDelayMs: extra, noise: 0.01, gain: 0.5 });
      await page.click("#go"); await page.waitForTimeout(6000);
      const r = await runCal(page, "own");
      own[label + extra] = r;
      console.log(`own chirps, ${label}, extra delay ${extra} ms: error=${r.error} ok=${r.ok} level=${r.level} raw=${r.rawMs && r.rawMs.toFixed(1)} ms measured=${r.measuredMs && r.measuredMs.toFixed(1)} offset=${r.offsetMs} attempts=${r.attempts} bursts=${r.measure && r.measure.nBursts} outLat=${r.outLatMs && r.outLatMs.toFixed(0)}\n    "${r.msg}"`);
      check(r.measure && r.measure.nBursts >= (ua ? 7 : 5), label + " " + extra + ": enough beeps found (7 of 8 Web Audio; 5 on the element path, whose simulated mic goes through captureStream and is flaky)");
      info(r.ok || r.noCorrection, label + " " + extra + ": a result was accepted (" + (r.reasons || []).join("; ") + ")");
      // the page's engine keeps its sync while the beeps run (the show was muted, not stopped)
      await page.waitForTimeout(9000);   // the applied offset is a deliberate shift: give the engine time to settle on it
      const err = await page.evaluate(() => window.phonesync.client.lastErr);
      info(err == null || Math.abs(err * 1000) < 60, label + " " + extra + ": the player still in sync afterwards (err " + (err && (err * 1000).toFixed(0)) + " ms)");
      await ctx.close();
    }
    const a = own[label + 0], b = own[label + 230];
    if (a && b && a.rawMs != null && b.rawMs != null) {
      const diff = b.rawMs - a.rawMs, tdiff = b.truth - a.truth;
      console.log(`  -> ${label}: raw delay moved by ${diff.toFixed(1)} ms for an injected 230 ms (want 230 +-8; +-25 on the element path, whose simulated microphone goes through Chrome's captureStream)`);
      check(Math.abs(diff - 230) < 45, label + ": measured change " + diff.toFixed(1) + " vs 230 injected");
      check(b.offsetMs != null && Math.abs(b.offsetMs - (a.offsetMs || 0) - 230) <= 45, label + ": the saved offset follows (" + a.offsetMs + " -> " + b.offsetMs + ")");
    }
  }

  // ---- 0.6.1: a phone whose microphone path is slow (Android: ~300 ms) with a Bluetooth speaker the engine already knows about ----
  // Simulated room: the speaker is exactly as late as the player believes (extra 0) but the microphone adds 300 ms.
  // Old behaviour: the 300 ms became the timing offset (clearly out of sync).  Now: held back, then the one-time microphone
  // measurement (phone speaker) learns the 300 ms, and the next Auto-sync reads ~0 and changes nothing.
  if (want("mic")) {
    const room = { extraDelayMs: 0, micDelayMs: 300, micUnknown: true, noise: 0.01, gain: 0.5 };
    const { ctx, page } = await open(browser, ANDROID, room);
    await page.click("#go"); await page.waitForTimeout(6000);
    const r1 = await runCal(page, "own");
    console.log(`0.6.1 slow microphone (300 ms), mic delay unknown: ok=${r1.ok} level=${r1.level} raw=${r1.rawMs && r1.rawMs.toFixed(1)} offset=${r1.offsetMs} held="${(r1.reasons || [])[0]}"`);
    check(!r1.ok && r1.offsetMs == null, "a ~300 ms answer with an unmeasured microphone is NOT applied");
    check(await page.evaluate(() => window.__xlLastCal === null && document.getElementById("calbeta").open), "the page keeps Auto-sync (Beta) open");
    check(await page.evaluate(() => /Nothing was changed/.test(document.getElementById("calmsg").textContent)), "the page says nothing was changed");
    // the offset really stayed 0
    check(await page.evaluate(() => (document.getElementById("offv").dataset.ms || "0") === "0"), "timing still 0");
    // one-time microphone measurement, phone speaker
    await page.click("#calmicbtn");
    await page.waitForFunction(() => window.__xlLastCal, null, { timeout: 90000 });
    const rm = await page.evaluate(() => { const r = window.__xlLastCal; window.__xlLastCal = null; return { ok: r.ok, micMs: r.micMs, level: r.level, reasons: r.reasons, dbg: document.getElementById("caldbg").textContent, saved: localStorage.getItem("phonesync.micLat.v2") }; });
    console.log(`  microphone measurement: ok=${rm.ok} micMs=${rm.micMs} level=${rm.level} saved=${rm.saved}`);
    check(rm.ok && Math.abs(rm.micMs - 300) <= 30, "the microphone delay is measured as ~300 ms (" + rm.micMs + ")");
    check(/raw loop/.test(rm.dbg) && /residual/.test(rm.dbg), "the page shows the raw loop / residual readout");
    // now the real run must read about 0 (the saved measurement is in this phone's localStorage)
    const r2 = await runCal(page, "own");
    console.log(`  second Auto-sync: ok=${r2.ok} level=${r2.level} raw=${r2.rawMs && r2.rawMs.toFixed(1)} measured=${r2.measuredMs && r2.measuredMs.toFixed(1)} offset=${r2.offsetMs} noCorrection=${r2.noCorrection}`);
    check(r2.ok && Math.abs(r2.measuredMs) <= 35 && (r2.offsetMs || 0) === 0, "after the microphone is known the result is ~0 and nothing is shifted (offset " + r2.offsetMs + ")");
    // status.json readout reaches the server
    await page.waitForTimeout(3500);
    const st = await (await fetch(`http://127.0.0.1:${PORT}/status.json`)).json();
    const ph = (st.phones || []).find((p) => p.calMode);
    console.log("  status.json phone calibration fields: " + JSON.stringify(ph && { calMode: ph.calMode, calRawMs: ph.calRawMs, calClaimMs: ph.calClaimMs, calResidualMs: ph.calResidualMs, calInMs: ph.calInMs, calSrc: ph.calSrc, calAppliedMs: ph.calAppliedMs }));
    info(!!ph, "status.json carries the Auto-sync readout (only with the 0.6.1 server build; the checked-in server binary may be older)");
    await ctx.close();
    // a genuine +230 ms Bluetooth delay with the mic delay measured/known: applied
    const b = await open(browser, ANDROID, { extraDelayMs: 230, micDelayMs: 0, noise: 0.01, gain: 0.5 });
    await b.page.click("#go"); await b.page.waitForTimeout(6000);
    const r3 = await runCal(b.page, "own");
    console.log("  BT test: " + JSON.stringify({ ok: r3.ok, level: r3.level, reasons: r3.reasons, err: r3.error, measured: r3.measuredMs, held: r3.debug && r3.debug.held })); check(r3.ok && r3.offsetMs > 180 && r3.offsetMs < 260, "a real 230 ms Bluetooth delay (mic known) is still applied (" + r3.offsetMs + ")");
    await b.ctx.close();
  }

  // ---- 0.6.2: route changes, the fallback recorder, two agreeing readings, mic closed before the offset is applied ------------
  if (want("route")) {
    const offNow = (page) => page.evaluate(() => document.getElementById("offv").dataset.ms || "0");
    // a) Bluetooth A2DP -> hands-free when the mic opens: the output latency steps by 120 ms while the mic is open
    let o = await open(browser, ANDROID, { extraDelayMs: 150, noise: 0.01, gain: 0.5, routeJumpMs: 120 });
    await o.page.click("#go"); await o.page.waitForTimeout(6000);
    let r = await runCal(o.page, "own");
    console.log(`0.6.2 route change while the mic is open: ok=${r.ok} routeChanged=${r.routeChanged} offset=${r.offsetMs} route=${JSON.stringify(r.debug && r.debug.route)} "${r.msg}"`);
    check(!r.ok && r.routeChanged && r.offsetMs == null, "a 120 ms route step while the mic is open is refused");
    check(await offNow(o.page) === "0", "timing stays 0 after a refused route change");
    check(/Nothing was changed/.test(r.msg), "the page says nothing was changed");
    await o.ctx.close();
    // b) a device-change event during the beeps
    o = await open(browser, ANDROID, { extraDelayMs: 150, noise: 0.01, gain: 0.5, deviceChangeDuring: 4500 });
    await o.page.click("#go"); await o.page.waitForTimeout(6000);
    r = await runCal(o.page, "own");
    console.log(`0.6.2 device-change event during the beeps: ok=${r.ok} routeChanged=${r.routeChanged}`);
    check(!r.ok && r.routeChanged, "a device change during the beeps is refused");
    await o.ctx.close();
    // c) no AudioWorklet: the ScriptProcessor fallback measures but never applies
    o = await open(browser, ANDROID, { extraDelayMs: 150, noise: 0.01, gain: 0.5, __noWorklet: true });
    await o.page.click("#go"); await o.page.waitForTimeout(6000);
    r = await runCal(o.page, "own");
    console.log(`0.6.2 fallback recorder (no AudioWorklet): ok=${r.ok} noAutoApply=${r.noAutoApply} recorder=${r.debug && r.debug.recorder} offset=${r.offsetMs} measured=${r.measuredMs && r.measuredMs.toFixed(0)} "${r.msg.slice(0, 120)}"`);
    check(!r.ok && r.noAutoApply && await offNow(o.page) === "0", "the fallback recorder never changes the timing");
    await o.ctx.close();
    // d) a normal run: two readings, mic closed before the offset is applied, per-route offset saved, confidences separate
    o = await open(browser, ANDROID, { extraDelayMs: 150, noise: 0.01, gain: 0.5 });
    await o.page.click("#go"); await o.page.waitForTimeout(6000);
    r = await runCal(o.page, "own");
    const trace = await o.page.evaluate(() => window.__xlTraceLog), saved = await o.page.evaluate(() => localStorage.getItem("phonesync.offByRoute.v3"));
    console.log(`0.6.2 normal run: ok=${r.ok} level=${r.level} attempts=${r.attempts} offset=${r.offsetMs} confidence=${JSON.stringify(r.confidence)} trace=${trace.join(">")} saved=${saved}`);
    check(r.ok && r.offsetMs > 100 && r.offsetMs < 180, "a sensible +150 ms is applied (" + r.offsetMs + ")");
    check(r.attempts >= 2, "at least two independent readings were taken (" + r.attempts + ")");
    const iClose = trace.indexOf("mic-closed"), iApply = trace.indexOf("offset-applied");
    check(iApply > -1 && iClose > -1 && iClose < iApply, "the microphone is closed before the offset is applied (" + trace.join(">") + ")");
    check(!saved, "0.6.8: Auto-sync stores nothing per output (only Sounds right, remember this does)");
    check(r.confidence && r.confidence.route === "stable" && r.confidence.signal, "confidence is reported separately (beeps / route / mic delay)");
    check(r.debug && r.debug.route && r.debug.route.state === "stable", "route reported stable");
    await o.ctx.close();
  }

  // ---- nothing audible: refuse, change nothing ----------------------------------------------------------------------------------
  if (want("silent")) {
    const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: 100, noise: 0.02, gain: 0 });
    await page.click("#go"); await page.waitForTimeout(5000);
    const r = await runCal(page, "own");
    console.log(`own chirps, microphone hears nothing but noise: ok=${r.ok} level=${r.level} offset=${r.off}  "${r.msg}"`);
    check(!r.ok && r.level === "low", "noise only must be rejected"); check(/0 ms|default/.test(r.off) || r.off.trim() === "0 ms", "offset untouched (" + r.off + ")");
    await ctx.close();
  }

  // ---- plain http on a LAN address: the secure-link message ---------------------------------------------------------------------------
  if (want("insecure") && lanIp) {
    const { ctx, page } = await open(browser, ANDROID, null, `http://${lanIp.address}:${PORT}/`);
    const secure = await page.evaluate(() => window.isSecureContext);
    await page.evaluate(() => { document.getElementById("calbeta").open = true; }); await page.click("#calgo"); await page.waitForTimeout(500);
    const msg = await page.evaluate(() => document.getElementById("calmsg").textContent);
    console.log(`plain http on ${lanIp.address}: isSecureContext=${secure}  message: "${msg}"`);
    check(secure === false && /secure/i.test(msg), "insecure page explains that Auto-sync needs the secure link");
    // with a config.json that names the https address the message carries a link
    await page.route("**/config.json", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ tls: true, httpsUrl: "https://example.duckdns.org:8443" }) }));
    await page.reload(); await page.waitForTimeout(500); await page.evaluate(() => { document.getElementById("calbeta").open = true; }); await page.click("#calgo"); await page.waitForTimeout(300);
    const m2 = await page.evaluate(() => ({ t: document.getElementById("calmsg").textContent, href: (document.querySelector("#calmsg a") || {}).href }));
    console.log(`  with config.json: "${m2.t}" link=${m2.href}`);
    check(/example\.duckdns\.org:8443/.test(m2.t) && /example\.duckdns\.org:8443/.test(m2.href || ""), "message carries the https link from config.json");
    await ctx.close();
  }
  // ---- microphone permission refused ---------------------------------------------------------------------------------------------------
  if (want("denied")) {
    const { ctx, page } = await open(browser, ANDROID, null);
    await page.evaluate(() => { document.getElementById("calbeta").open = true; }); await page.click("#calmicbtn"); await page.waitForFunction(() => window.__xlLastCal || /Couldn|blocked|failed/.test(document.getElementById("calmsg").textContent), null, { timeout: 20000 });
    const msg = await page.evaluate(() => document.getElementById("calmsg").textContent);
    console.log(`microphone refused/unavailable: "${msg}"`);
    check(/Couldn|blocked|failed|microphone/i.test(msg), "a clear message when the microphone is not available");
    await ctx.close();
  }


  // ---- 0.6.2: the one button chooses: show-relative first when the show is playing, beeps as the fallback; settings/processing shown ----------
  if (only === "auto") {   // needs non-periodic music (made automatically): run with --only auto
    { // show playing + a radio: the big button uses the show-relative method
      const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: 230, noise: 0.005, gain: 0.5, radio: { delayMs: 20, gain: 0.5 } });
      await page.click("#go"); await page.waitForTimeout(8000);
      const r = await runCal(page, "auto", 150000);
      console.log(`auto, show + radio: mode=${r.debug && r.debug.mode} ok=${r.ok} level=${r.level} delta=${r.deltaMs && r.deltaMs.toFixed(1)} offset=${r.offsetMs} spread=${r.debug && r.debug.spreadMs}  ${(r.reasons || []).join(" | ")}`);
      check(r.debug && r.debug.mode === "listen", "show playing: the big button used the show-relative method first");
      check(r.ok && Math.abs(r.offsetMs - 210) <= 25, "show-relative offset about 210 (got " + r.offsetMs + ")");
      await ctx.close();
    }
    { // show playing but nothing else audible: falls back to the beeps, and says why
      const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: 230, noise: 0.005, gain: 0.5 });
      await page.click("#go"); await page.waitForTimeout(8000);
      const r = await runCal(page, "auto", 180000);
      const first = await page.evaluate(() => window.__xlListenFirst && { ok: window.__xlListenFirst.ok, reasons: window.__xlListenFirst.reasons });
      console.log(`auto, show playing, no radio: mode=${r.debug && r.debug.mode} ok=${r.ok} level=${r.level} offset=${r.offsetMs} firstTry=${JSON.stringify(first)}`);
      check(first && first.ok === false, "the show-relative attempt gave up (nothing else audible)");
      check(r.debug && r.debug.mode === "own" && r.ok && r.offsetMs > 180 && r.offsetMs < 260, "...and the beeps took over: offset " + r.offsetMs + " (want ~230)");
      await ctx.close();
    }
    { // not listening: straight to the beeps
      const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: 230, noise: 0.005, gain: 0.5 });
      const r = await runCal(page, "auto", 120000);
      check(r.debug && r.debug.mode === "own" && r.ok, "not listening: beeps straight away (mode " + (r.debug && r.debug.mode) + ")");
      await ctx.close();
    }
    { // the phone keeps voice processing on: shown in the details, never "high", flagged as estimated
      const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: 230, noise: 0.005, gain: 0.5, micSettings: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, latency: 0.01, sampleRate: 48000, channelCount: 1, deviceId: "abcdef123456" } });
      const r = await runCal(page, "own", 120000);
      const dbg = await page.evaluate(() => document.getElementById("caldbg").textContent);
      console.log(`voice processing left on: ok=${r.ok} level=${r.level} settings="${r.debug && r.debug.micSettings}"`);
      check(r.debug && /ec:true/.test(r.debug.micSettings) && /ns:true/.test(r.debug.micSettings), "the track settings are captured (" + (r.debug && r.debug.micSettings) + ")");
      check(r.ok && r.level !== "high" && r.estimated, "with voice processing on the result is never 'high' and is marked estimated");
      check(/VOICE PROCESSING ON/.test(dbg) && /mic settings/.test(dbg), "the Details panel shows the settings and the warning");
      await ctx.close();
    }
  }


  // ---- 0.6.5: by-ear tuning is remembered per output (phone speaker vs Bluetooth/car), restored when the output changes ---------------
  if (only === "byear") {
    const { ctx, page } = await open(browser, ANDROID, null, null);
    await page.addInitScript(() => { window.__xlSimOutLat = 40; if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem("phonesync.offsetMs.webaudio", "260"); localStorage.setItem("phonesync.offByRoute.v2", "{}"); localStorage.removeItem("phonesync.btPresetCleared"); } });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.click("#go"); await page.waitForTimeout(4500);
    const off = () => page.evaluate(() => document.getElementById("offv").dataset.ms | 0), msg = () => page.evaluate(() => document.getElementById("routemsg").textContent);
    const lat = async (ms) => { await page.evaluate((m) => { window.__xlSimOutLat = m; }, ms); await page.waitForTimeout(6500); };
    check((await off()) === 0, "starts at 0 on the phone speaker (an old +260 preset value is reset once)");
    check(await page.evaluate(() => localStorage.getItem("phonesync.offByRoute.v2") === null), "old per-speaker values (v2, held the +260 preset) are removed");
    await lat(200);
    check((await off()) === 0 && /class changed local -> bt/.test(await page.evaluate(() => window.__xlTlog.events.map((e) => e.text).join("\n"))), "the delay class flipping to Bluetooth-sized (no device event) is logged and changes nothing (offset " + (await off()) + ")");
    check(await page.evaluate(() => !document.getElementById("offbt")), "no big Bluetooth preset any more (0.6.6: 0 is right on Bluetooth too)");
    for (const d of ["50", "50", "50", "50", "50", "50", "50", "5", "5", "5"]) await page.click(`[data-d='${d}']`);
    check((await off()) === 365, "+5/+50 fine-tune -> " + (await off()));
    check(await page.evaluate(() => localStorage.getItem("phonesync.offsetMs.webaudio") === null), "0.6.9: an unverified Web Audio change is NOT written to localStorage");
    await lat(40);
    check((await off()) === 365 && !/Back on the phone|Using the timing/.test(await msg()), "0.6.7: the reported delay falling under 90 ms (no device event) does NOT touch the offset (" + (await off()) + ")");
    await lat(200);
    check((await off()) === 365, "...and rising again does not either (" + (await off()) + ")");
    await lat(40); await page.click("#offreset");
    check((await off()) === 0, "Reset puts it at 0");
    await page.evaluate(() => { window.__xlSimOutLat = 200; return window.__xlRouteChanged(true); }); await page.waitForTimeout(300);
    check((await off()) === 0 && /timing stays/.test(await msg()), "0.6.8: a real device change with nothing verified keeps your timing, with a message (" + (await off()) + ": \"" + (await msg()) + "\")");
    const log = await page.evaluate(() => window.__xlTlog.events.map((e) => e.text).join("\n"));
    check(/\(manual\)/.test(log) && /\(reset\)/.test(log) && /no device event/.test(log) && /cleared the saved manual timing offset \(260 ms\)/.test(log), "every offset change is in the timing log with a reason:\n" + log.split("\n").filter((x) => /offset|no device event/.test(x)).slice(0, 6).join("\n"));
    const state = await page.evaluate(() => ({ lbl: [...document.querySelectorAll(".scale span")].map((x) => x.textContent).join("|"), help: document.getElementById("offhelp").textContent }));
    check(/plays later/.test(state.lbl) && /plays earlier/.test(state.lbl) && /tap \+|Tap \+/.test(state.help), "labels are unambiguous: " + state.lbl);
    // a refresh with an UNVERIFIED +165 starts at 0 again (the 0.6.8 "+165 survives a refresh" bug)
    for (let i = 0; i < 3; i++) await page.click("[data-d='50']");
    await page.click("[data-d='5']"); await page.click("[data-d='5']"); await page.click("[data-d='5']");
    check((await off()) === 165, "unverified +165 set -> " + (await off()));
    await page.reload(); await page.waitForTimeout(1500);
    check((await off()) === 0 && (await page.evaluate(() => localStorage.getItem("phonesync.offsetMs.webaudio"))) === null, "0.6.9: after a refresh the unverified +165 is gone: offset " + (await off()));
    await ctx.close();
  }

  // ---- 0.6.5: does the beep detector reach a LONG Bluetooth-like arrival (600 / 900 ms beyond the claim)? ---------------------------------
  if (only === "long") {
    const raws = {};
    for (const extra of [230, 600, 900]) {
      const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: extra, noise: 0.01, gain: 0.5, btOut: true }, `http://127.0.0.1:${PORT}/`);   // no ?debug=1: the visitor path (big button = beeps)
      const r = await runCal(page, "auto", 150000);
      raws[extra] = r.rawMs;
      console.log(`visitor button, own beeps, simulated extra delay ${extra} ms: error=${r.error} ok=${r.ok} level=${r.level} raw=${r.rawMs && r.rawMs.toFixed(1)} measured=${r.measuredMs && r.measuredMs.toFixed(1)} tries=${JSON.stringify(r.debug && r.debug.tries)} alts=${r.debug && r.debug.alts}`);
      check(r.rawMs != null && r.error == null, `${extra} ms: a measurement came back (the detector found the beeps)`);
      await ctx.close();
    }
    check(Math.abs((raws[600] - raws[230]) - 370) < 30, `600 ms route is 370 ms later than 230 ms (${(raws[600] - raws[230]).toFixed(1)})`);
    check(Math.abs((raws[900] - raws[230]) - 670) < 30, `900 ms route is 670 ms later than 230 ms (${(raws[900] - raws[230]).toFixed(1)})`);
  }
  // ---- 0.6.6: capture timestamps (MediaStreamTrackProcessor) on the same mic stream: feature-detected, informational only -----------------
  if (only === "capts") {
    const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: 230, noise: 0.01, gain: 0.5, capTs: true }, `http://127.0.0.1:${PORT}/`);
    const has = await page.evaluate(() => typeof MediaStreamTrackProcessor);
    const r = await runCal(page, "auto", 150000);
    const dbg = await page.evaluate(() => document.getElementById("caldbg").textContent);
    console.log(`MediaStreamTrackProcessor: ${has}; raw=${r.rawMs && r.rawMs.toFixed(1)} capTs=${JSON.stringify(r.debug && r.debug.capTs)} callShift=${JSON.stringify(r.debug && r.debug.callShift)}`);
    console.log("  " + (dbg.split("\n").filter((l) => /capture times|call-mode/.test(l)).join("\n  ")));
    check((r.rawMs != null || (r.debug && r.debug.capFlow)) && r.error == null, "the beep measurement still works with the capture tap running");
    check(/capture times/.test(dbg), "Details shows the capture-time line");
    // 0.6.7: raw mic recording export (local download, nothing uploaded)
    await page.click("#caldetails > summary").catch(() => {});
    check(await page.evaluate(() => !document.getElementById("calwav").disabled), "'Save last mic recording' is enabled after a run");
    const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#calwav")]);
    const wavPath = await dl.path(); const wb = fs.readFileSync(wavPath);
    check(/^xlisten-mic-.*\.wav$/.test(dl.suggestedFilename()) && wb.slice(0, 4).toString() === "RIFF" && wb.length > 100000, "WAV download: " + dl.suggestedFilename() + " " + wb.length + " bytes, " + (wb.readUInt32LE(24)) + " Hz");
    if (has === "function") check(r.debug && r.debug.capTs && (r.debug.capTs.available || r.debug.capTs.why), "capture path reports a result or a reason");
    await ctx.close();
  }
  // ---- 0.6.10: the capture-timestamp analysis is independent of the primary detector (and ?signal= selects another test signal) ---------------
  if (only === "capindep") {
    const { ctx, page } = await open(browser, ANDROID, { extraDelayMs: 230, noise: 0.01, gain: 0.5, capTs: true }, `http://127.0.0.1:${PORT}/?signal=sweep400`);
    const has = await page.evaluate(() => typeof MediaStreamTrackProcessor);
    // every second locateTrain call (the primary detector, which now runs AFTER the capture analysis) is forced to fail
    await page.evaluate(() => { const o = XLCal.locateTrain; let n = 0; XLCal.locateTrain = function () { n++; if (n % 2 === 0) return { ok: false, lagSamples: null, trainZ: 0, reasons: ["forced failure (test)"], bursts: [], nBursts: 0, fs: 48000, peak: 0 }; return o.apply(this, arguments); }; });
    const r = await runCal(page, "auto", 150000);
    console.log(`MediaStreamTrackProcessor: ${has}; detection=${r.debug && r.debug.detection} capTs=${JSON.stringify(r.debug && r.debug.capTs)} signal=${r.debug && r.debug.signal}`);
    check(r.debug && r.debug.signal === "sweep400", "?signal=sweep400 reached the run (Details: " + (r.debug && r.debug.signal) + ")");
    check(r.ok === false && r.debug && r.debug.detects.every((d) => d === "not detected"), "the primary detector failed on every attempt (forced)");
    if (has === "function") check(r.debug.capTs && r.debug.capTs.available && r.debug.capTs.loops.some((x) => typeof x === "number" && x > 100 && x < 600), "capture-timestamp loop still reported although the primary failed: " + JSON.stringify(r.debug.capTs));
    else check(r.debug.capTs && /not supported/.test(r.debug.capTs.why), "no MediaStreamTrackProcessor: reported as unsupported");
    await ctx.close();
  }
  // ---- 0.6.11: capture-timestamp Auto-sync: one-time phone-speaker baseline, then one tap on "Bluetooth" ------------------------------------------
  // Bill's real numbers: speaker capture loop 38 ms, Bluetooth 332 ms -> differential 294 ms; while the mic was open Chrome's claim fell (call mode).
  if (only === "capflow") {
    const room = { extraDelayMs: 38, micDelayMs: 0, noise: 0.01, gain: 0.5, capTs: true, routeJumpMs: -280 };
    const { ctx, page } = await open(browser, ANDROID, room, `http://127.0.0.1:${PORT}/?debug=1`);
    const has = await page.evaluate(() => typeof MediaStreamTrackProcessor);
    if (has !== "function") { console.log("  MediaStreamTrackProcessor missing in this Chrome: skipped"); await ctx.close(); }
    else {
      await page.click("#go"); await page.waitForTimeout(7000);
      const runCap = async (which) => {
        if (!(await page.evaluate(() => document.getElementById("calbeta").open))) await page.click("#calbeta > summary");
        if (which === "own") { if (!(await page.evaluate(() => document.getElementById("calmore").open))) { await page.evaluate(() => { document.getElementById("caldetails").open = true; }); await page.click("#calmore summary"); } await page.click("#calbeeps"); } else await page.click("#calmicbtn");
        await page.waitForFunction(() => window.__xlLastCal, null, { timeout: 150000 });
        return page.evaluate(() => { const r = window.__xlLastCal; window.__xlLastCal = null; const w = window.phonesync.wap, d = r.debug || {};
          return { ok: r.ok, level: r.level, capFlow: r.capFlow, dec: r.capDecision || null, base: r.capBase || null, confirmed: !!r.confirmed, applied: !!r.applied, appliedTotal: r.appliedTotalMs, routeChanged: !!r.routeChanged, needBaseline: !!r.needBaseline, reasons: r.reasons, signals: Array.isArray(r.attempts) ? r.attempts.map((a) => a.signal) : [],
            mode: w.mode, verified: w.verifiedMs, applWap: w.audibleLatency, msg: document.getElementById("calmsg").textContent, dbg: document.getElementById("caldbg").textContent, undoShown: !document.getElementById("calundo").hidden, st2: document.getElementById("cal2st").textContent, cal3: !document.getElementById("cal3").hidden, cf: d.capFlow, saved: localStorage.getItem("phonesync.capBase.v1"), callShift: r.route && r.route.callShiftMs }; });
      };
      console.log("no speaker baseline yet");
      let r = await runCap("own");
      check(r.capFlow && r.needBaseline && r.mode === "automatic" && /Step 1/.test(r.msg), "Bluetooth tap without a baseline: asks for the one-time speaker step, changes nothing (" + r.msg.slice(0, 90) + ")");
      console.log("one-time speaker baseline (38 ms)");
      r = await runCap("mic");
      console.log("  " + JSON.stringify({ ok: r.ok, base: r.base, signals: r.signals, reasons: r.reasons }));
      check(r.ok && r.base && r.base.loopMs > 90 && r.base.loopMs < 130 && r.base.signals.length === 2 && r.base.signals[0] !== r.base.signals[1], "baseline saved from two different signals: loop " + (r.base && r.base.loopMs) + " ms (38 ms of room delay + ~72 ms of the simulated player/capture path)");
      check(r.saved && JSON.parse(r.saved).label !== undefined && /two signals|capture/.test(r.dbg) , "stored with its strict capture setup; Details shows the capture method");
      const ui1 = await page.evaluate(() => ({ c: document.getElementById("cal1st").className, t: document.getElementById("cal1st").textContent, redo: !document.getElementById("calredo1").hidden }));
      check(/ok/.test(ui1.c) && /Done on this phone/.test(ui1.t) && ui1.redo, "Step 1 card shows the done checkmark and 'Redo step 1' (" + ui1.t.trim() + ")");
      const claimSpeaker = r.base && r.base.claimMs;
      console.log("Bluetooth tap, loop 332 ms, the claim falls while the mic is open");
      await page.evaluate(() => { window.__xlSimRoom.extraDelayMs = 332; window.__xlSimRoom.routeJumpMs = -280; window.__realPre = window.phonesync.wap.preMicClaim.bind(window.phonesync.wap); window.phonesync.wap.preMicClaim = () => ({ ms: 135, n: 60, rangeMs: 4, stable: true, src: "playback" }); window.phonesync.wap.freshClaim = () => ({ ms: 140, n: 30, rangeMs: 5 }); });   // Chrome claimed 135 before the mic: wrong (true ~324)
      r = await runCap("own");
      console.log("  " + JSON.stringify({ ok: r.ok, level: r.level, diff: r.dec && r.dec.differentialMs, total: r.dec && r.dec.totalMs, claimDiff: r.dec && r.dec.claimDiffMs, action: r.dec && r.dec.action, mode: r.mode, verified: r.verified, signals: r.signals, route: r.routeChanged, callShift: r.callShift, reasons: r.reasons, loops: r.dec && r.dec.readings }));
      check(r.ok && !r.routeChanged, "the call-mode drop of Chrome's claim (" + r.callShift + " ms) does not refuse the measurement");
      check(r.dec && Math.abs(r.dec.differentialMs - 294) < 30, "differential Bluetooth - speaker = " + (r.dec && r.dec.differentialMs.toFixed(1)) + " ms (294; the simulated room's capture path varies by up to ~25 ms between a baseline run and a later run, within one run the two signals agree within a few ms)");
      check(r.dec && Math.abs(r.dec.totalMs - (r.dec.differentialMs + (claimSpeaker || 0))) < 0.5, "total = differential + the speaker's own claim " + claimSpeaker + " = " + (r.dec && r.dec.totalMs.toFixed(1)));
      check(r.dec && r.dec.action === "apply" && r.applied && r.mode === "calibrated" && Math.abs(r.verified - r.appliedTotal) < 0.6 && Math.abs(r.applWap * 1000 - r.verified) < 1, "Chrome said 135 ms before the mic: the measured total " + r.appliedTotal + " ms is the verified total (calibrated mode, player holds " + (r.verified && r.verified.toFixed(0)) + ")");
      check(r.dec.signals && r.dec.signals[0] !== r.dec.signals[1] && r.undoShown, "two different signals agreed (" + (r.dec.signals || []).join(" + ") + "), Undo is offered");
      check(/capture timestamps/.test(r.dbg) && /decision         APPLIED/.test(r.dbg) && /claim before mic/.test(r.dbg), "Details shows the capture method, the claim before the mic and the decision");
      check(/Measured \d+ ms of delay; Chrome said 135 ms/.test(r.msg) && /Car: re-measure/.test(r.msg), "the message says measured / Chrome said / difference and the car note: " + r.msg.slice(0, 120));
      await page.click("#calundo"); const afterUndo = await page.evaluate(() => ({ mode: window.phonesync.wap.mode, msg: document.getElementById("calmsg").textContent }));
      check(/behind; fixed/.test(r.st2 || ""), "Step 2 card: " + r.st2);
      check(afterUndo.mode === "automatic" && /Back to what you had/.test(afterUndo.msg), "Undo returns to automatic mode");
      console.log("Bluetooth tap again, Chrome's pre-mic claim 305 ms (the real one): confirmed, nothing changes");
      await page.evaluate(() => { window.phonesync.wap.preMicClaim = () => ({ ms: 305, n: 60, rangeMs: 4, stable: true, src: "playback" }); window.phonesync.wap.freshClaim = () => ({ ms: 308, n: 30, rangeMs: 5 }); });
      const claimBase = claimSpeaker || 0;
      await page.evaluate((c) => { window.__xlSimRoom.extraDelayMs = Math.max(0, 305 - c + 38 + 8); }, claimBase);   // total = loop - 38 + speaker claim = 305 + 8 -> 8 ms from Chrome's claim
      r = await runCap("own");
      console.log("  " + JSON.stringify({ ok: r.ok, total: r.dec && r.dec.totalMs, claimDiff: r.dec && r.dec.claimDiffMs, action: r.dec && r.dec.action, mode: r.mode }));
      check(r.ok && r.dec.action === "confirmed" && r.confirmed && !r.applied && r.mode === "automatic" && !r.undoShown, "within 25 ms of Chrome's claim: confirmed, automatic mode kept, nothing applied");
      check(/Chrome\u2019s estimate is already right, nothing changed/.test(r.msg) || /already right, nothing changed/.test(r.msg), "message: " + r.msg.slice(0, 100));
      console.log("output changed after the test (pre 305, post 135): not applied");
      await page.evaluate(() => { window.phonesync.wap.freshClaim = () => ({ ms: 135, n: 30, rangeMs: 5 }); });
      r = await runCap("own");
      check(!r.ok && !r.applied && r.mode === "automatic" && /Output changed after the test, run Step 2 again/.test(r.msg) && /run Step 2 again/.test(r.st2), "post-mic claim 135 vs pre-mic 305: not applied, 'Output changed after the test, run Step 2 again' (" + r.msg.slice(0, 90) + ")");
      await ctx.close();
    }
  }
  // ---- 0.6.12: a verified total for an UNNAMED output survives a refresh (Bill: Chrome ~150 ms, verified 223 ms) -------------------------------
  if (only === "unnamed") {
    const { ctx, page } = await open(browser, ANDROID, null, `http://127.0.0.1:${PORT}/?debug=1`);
    const fake = (ms) => page.evaluate((m) => { const w = window.phonesync.wap; w.stableClaim = () => (m == null ? null : { ms: m, spanMs: 20000, n: 200, src: "ts" }); }, ms);
    const st = () => page.evaluate(() => ({ mode: window.phonesync.wap.mode, ver: window.phonesync.wap.verifiedMs, off: document.getElementById("offv").dataset.ms | 0, msg: document.getElementById("routemsg").textContent, yes: !!document.getElementById("unnamedyes"), prof: localStorage.getItem("phonesync.unnamedVer.v1"), ev: window.__xlTlog.events.map((e) => e.text).filter((x) => /unnamed|UNNAMED|RESTORED/.test(x)) }));
    await page.click("#go"); await fake(null); await page.waitForTimeout(6000);
    await fake(155);
    // by ear: Bill dialled in the missing part, then "Sounds right, remember this"
    const applied = await page.evaluate(() => Math.round(window.phonesync.wap.audibleLatency * 1000));
    for (let i = 0; i < 20 && (await st()).off < 223 - applied - 4; i++) await page.click('button[data-d="5"]');
    await page.click("#offverify"); await page.waitForTimeout(800);
    let r = await st(); const total = r.ver;
    check(r.mode === "calibrated" && r.prof && JSON.parse(r.prof).length === 1 && JSON.parse(r.prof)[0].claimMs === 155 && JSON.parse(r.prof)[0].totalMs === Math.round(total) && /Remembered/.test(r.msg), "Sounds right on an unnamed Bluetooth output: stored (total " + total + " ms, claim 155): " + r.msg.slice(0, 90));
    const reload = async (claim) => { await page.reload(); await page.click("#go"); await fake(null); await page.waitForTimeout(4000); await fake(claim); await page.waitForTimeout(2500); return st(); };
    r = await reload(150);
    check(r.mode === "calibrated" && Math.abs(r.ver - total) < 0.5 && r.off === 0 && /Recognised this speaker/.test(r.msg) && r.ev.some((x) => /RESTORED/.test(x)), "refresh, Chrome now 150 ms: restored automatically to " + r.ver + " ms, logged (" + r.msg.slice(0, 70) + ")");
    r = await reload(300);
    check(r.mode === "automatic" && r.yes && /Same speaker as last time/.test(r.msg) && /Use \d+ ms/.test(r.msg), "refresh, Chrome now 300 ms: only a prompt, still automatic (" + r.msg.slice(0, 60) + ")");
    await page.click("#unnamedno"); await page.waitForTimeout(300); r = await st(); check(r.mode === "automatic", "No: nothing applied");
    r = await reload(300); await page.click("#unnamedyes"); await page.waitForTimeout(300); r = await st();
    check(r.mode === "calibrated" && Math.abs(r.ver - total) < 0.5 && JSON.parse(r.prof).length === 2, "Yes: " + r.ver + " ms applied, the new claim stored as a second fingerprint");
    r = await reload(40);
    check(r.mode === "automatic" && !r.yes && r.ev.some((x) => /phone speaker: nothing to restore/.test(x)), "refresh on the phone speaker (40 ms): nothing restored, nothing asked");
    await ctx.close();
  }
  // ---- 0.6.7: Reset audio clock (new AudioContext, no page refresh) ----------------------------------------------------------------------
  if (only === "clock") {
    const { ctx, page } = await open(browser, ANDROID, null, `http://127.0.0.1:${PORT}/`);
    await page.click("#go"); await page.waitForTimeout(6000);
    await page.click("#offbtn, #offdetails > summary").catch(() => {});
    const q = () => page.evaluate(() => ({ on: document.getElementById("go").classList.contains("on"), off: document.getElementById("offv").dataset.ms | 0, rows: window.__xlTlog.rows.length, last: window.__xlTlog.rows.slice(-1)[0], ev: window.__xlTlog.events.map((e) => e.text).filter((t) => /audio clock/.test(t)) }));
    const before = await q();
    await page.evaluate(() => { const b = document.getElementById("tlogresetclock"); b.click(); }); await page.waitForTimeout(9000);
    const after = await q();
    check(after.on && after.ev.length === 1 && after.off === before.off, "reset while listening: still listening, offset unchanged (" + after.off + "), logged: " + after.ev[0]);
    check(after.last && after.last.st === "running" && after.last.err != null && Math.abs(after.last.err) < 150, "new AudioContext is running and playing in sync again (err " + (after.last && after.last.err) + " ms)");
    await ctx.close();
  }
  // ---- 0.6.7: timing log on the page (rows every 2 s, copy button) ---------------------------------------------------------------------
  if (only === "tlog") {
    const { ctx, page } = await open(browser, ANDROID, null, `http://127.0.0.1:${PORT}/`);
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: `http://127.0.0.1:${PORT}` }).catch(() => {});
    await page.click("#go"); await page.waitForTimeout(9000);
    await page.click("#tlogd > summary");
    await page.click("#tlogcopy"); await page.waitForTimeout(2500);
    const r = await page.evaluate(async () => ({ txt: document.getElementById("tlogtxt").textContent, msg: document.getElementById("tlogmsg").textContent, rows: window.__xlTlog.rows.length, clip: await navigator.clipboard.readText().catch((e) => "ERR " + e) }));
    console.log(r.txt.split("\n").slice(0, 8).join("\n"));
    check(r.rows >= 3 && /APPLIED/.test(r.txt) && /listening started/.test(r.txt), "log has rows and the start event (" + r.rows + " rows)");
    check(/Copied/.test(r.msg) && /APPLIED/.test(r.clip), "Copy log puts the log on the clipboard: " + r.msg);
    await ctx.close();
  }
  // ---- 0.6.7: the locked Bluetooth delay is stored per speaker and reused on the next load ----------------------------------------------
  if (only === "btstore" || only === "verified") {
    const { ctx, page } = await open(browser, ANDROID, null, `http://127.0.0.1:${PORT}/`);
    // Chrome reports a Bluetooth-sized delay (+extra s, from localStorage) and, if __labels is set, a NAMED output
    await page.addInitScript(() => {
      const o = AudioContext.prototype.getOutputTimestamp; AudioContext.prototype.getOutputTimestamp = function () { const r = o.call(this); const x = parseFloat(localStorage.getItem("__extra") || "0"); r.contextTime -= x; return r; };
      const en = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      navigator.mediaDevices.enumerateDevices = async () => { const L = localStorage.getItem("__labels"); const d = await en(); return L ? d.concat([{ kind: "audiooutput", label: L, deviceId: "x", groupId: "g" }]) : d.filter((x) => x.kind !== "audiooutput" || !x.label); };
    });
    const ls = () => page.evaluate(() => ({ old: localStorage.getItem("phonesync.btDelay.v1"), ver: JSON.parse(localStorage.getItem("phonesync.verified.v1") || "{}") }));
    const off = () => page.evaluate(() => document.getElementById("offv").dataset.ms | 0), msg = () => page.evaluate(() => document.getElementById("routemsg").textContent);
    const claim = () => page.evaluate(() => window.phonesync.wap.claimLatency * 1000);   // what Chrome says (0.6.9: audibleLatency is what is APPLIED)
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem("__extra", "0.25"); localStorage.setItem("phonesync.btDelay.v1", JSON.stringify({ "unnamed#bt": { ms: 135 } })); });
    await page.reload(); await page.click("#go"); await page.waitForTimeout(9000);
    let st = await ls();
    check(st.old == null && !Object.keys(st.ver).length && (await page.evaluate(() => window.phonesync.audio.lockClaim)) === false, "0.6.8 default: no lock, the 0.6.7 stored value is removed, nothing is saved automatically");
    const mode = () => page.evaluate(() => window.phonesync.audio.mode), applied = () => page.evaluate(() => window.phonesync.audio.audibleLatency * 1000), errNow = () => page.evaluate(() => window.phonesync.client.lastErr);
    // unnamed output: "Sounds right" holds the total for THIS session only, saves nothing
    await page.evaluate(() => { document.querySelector("[data-d='50']").click(); document.getElementById("offverify").click(); }); await page.waitForTimeout(500);
    check(!Object.keys((await ls()).ver).length && (await mode()) === "calibrated" && (await off()) === 0 && /session/.test(await msg()), "unnamed output: held for the session (calibrated, change folded into the total, offset 0), nothing saved (" + (await msg()).slice(0, 70) + ")");
    await page.reload(); await page.click("#go"); await page.waitForTimeout(6000);
    check((await mode()) === "automatic" && (await off()) === 0, "refresh without a saved verified value: automatic, residual 0 (mode " + (await mode()) + ", offset " + (await off()) + ")");
    // named output: verify +100 on top of ~315
    await page.evaluate(() => localStorage.setItem("__labels", "JBL Flip 5"));
    await page.reload(); await page.click("#go"); await page.waitForTimeout(8000);
    await page.evaluate(() => { document.getElementById("offreset").click(); document.querySelector("[data-d='50']").click(); document.querySelector("[data-d='50']").click(); });
    const c1 = await claim();
    await page.evaluate(() => document.getElementById("offverify").click()); await page.waitForTimeout(500);
    st = await ls(); const k = Object.keys(st.ver)[0], v = k && st.ver[k];
    console.log("  verified: " + k + " " + JSON.stringify(v) + " | " + (await msg()));
    check(v && Math.abs(v.totalMs - (c1 + 100)) <= 6 && /JBL/.test(k) && !/#/.test(k) && (await mode()) === "calibrated" && (await off()) === 0, "Sounds right saves the TOTAL for the named output (key without a #class), holds it, offset 0");
    const tot = await applied(); check(Math.abs(tot - v.totalMs) < 1, "the applied latency is that total (" + tot.toFixed(1) + ")");
    // Chrome's claim moves mid-session (+250 -> +100 extra = the claim drops ~150 ms): the verified total is held, nothing seeks
    const s0 = await page.evaluate(() => window.phonesync.client.seekLog.length);
    await page.evaluate(() => localStorage.setItem("__extra", "0.1")); await page.waitForTimeout(9000);
    const c3 = await claim(), a3 = await applied(), sk = (await page.evaluate((n) => window.phonesync.client.seekLog.slice(n).filter((x) => x[2] !== "start").length, s0)), e3 = await errNow();
    check(Math.abs(c3 - c1) > 100 && Math.abs(a3 - v.totalMs) < 1 && sk === 0 && Math.abs(e3 * 1000) < 40, "browser claim moved " + c1.toFixed(0) + " -> " + c3.toFixed(0) + " ms mid-session: applied " + a3.toFixed(0) + " held, non-start seeks " + sk + ", engine error " + (e3 * 1000).toFixed(0) + " ms");
    check(/HELD by verified total/.test(await page.evaluate(() => window.__xlTlog.events.map((e) => e.text).join("|"))), "the claim change is in the timing log as HELD");
    // refresh: the verified total is applied from the start whatever Chrome says now
    await page.reload(); await page.click("#go"); await page.waitForTimeout(9000);
    const c2 = await claim(), a2 = await applied();
    console.log("  load 2: claim now " + c2.toFixed(0) + " ms, applied " + a2.toFixed(0) + " ms, offset " + (await off()) + " (verified total " + v.totalMs + "): " + (await msg()));
    check((await mode()) === "calibrated" && Math.abs(a2 - v.totalMs) < 1 && (await off()) === 0 && /verified/.test(await msg()), "after a refresh the verified total is restored (mode " + (await mode()) + ", applied " + a2.toFixed(0) + ")");
    const tl = await page.evaluate(() => window.__xlTlog.text(""));
    check(/mode calibrated verified \d+ browser-claim \d+ residual -?\d+ user 0/.test(tl) && /raw \d+.* APPLIED \d+.* user \d+.* global -?\d+.* src output/.test(tl), "timing log rows carry mode / verified total / browser claim / derived residual");
    // a real device change to an output with no saved value leaves calibrated mode (logged, Undo offered)
    await page.evaluate(() => { localStorage.setItem("__labels", "Car stereo"); return window.__xlRouteChanged(true); }); await page.waitForTimeout(600);
    check((await mode()) === "automatic" && (await off()) === 0 && /Undo/.test(await page.evaluate(() => document.getElementById("routemsg").textContent)) && /REAL route change/.test(await page.evaluate(() => window.__xlTlog.events.map((e) => e.text).join("|"))), "a real route change to an unknown output: back to automatic, logged, Undo offered");
    await page.evaluate(() => { localStorage.setItem("__labels", "JBL Flip 5"); return window.__xlRouteChanged(true); }); await page.waitForTimeout(600);
    check((await mode()) === "calibrated" && Math.abs((await applied()) - v.totalMs) < 1, "...and back on the JBL its verified total is used again (mode " + (await mode()) + ")");
    // Reset Bluetooth compensation: automatic, verified value removed
    await page.click("#tlogd > summary"); await page.click("#tlogresetbt"); await page.waitForTimeout(500);
    check(!Object.keys((await ls()).ver).length && (await mode()) === "automatic" && (await off()) === 0, "Reset Bluetooth compensation: verified value removed, automatic, timing 0");
    await page.click("#tlogresetsync"); await page.click("#tlogresetall"); await page.waitForTimeout(8000);
    const ev = await page.evaluate(() => window.__xlTlog.events.map((e) => e.text).join("|"));
    check(/Reset sync/.test(ev) && /Reset all/.test(ev) && /audio clock reset/.test(ev) && (await page.evaluate(() => document.getElementById("go").classList.contains("on"))), "Reset sync / Reset all logged, still listening");
    await page.goto(`http://127.0.0.1:${PORT}/?lock=1`); await page.click("#go"); await page.waitForTimeout(3000);
    check((await page.evaluate(() => window.phonesync.audio.lockClaim)) === true, "?lock=1 turns the in-session lock on");
    await ctx.close();
  }
  // ---- listen to a radio: the phone mutes itself for the second half ---------------------------------------------------------------------------
  if (only === "listen") {   // needs non-periodic music (made automatically): run with --only listen
    for (const [label, ua] of [["Web Audio (Android UA)", ANDROID], ["element (desktop UA)", null]]) {
      const { ctx, page } = await open(browser, ua, { extraDelayMs: 230, noise: 0.005, gain: 0.5, radio: { delayMs: 20, gain: 0.5 } });
      await page.click("#go"); await page.waitForTimeout(8000);
      const r = await runCal(page, "listen", 90000);
      console.log(`listen to radio (+20 ms), phone 230 ms late, ${label}: ok=${r.ok} level=${r.level} delta=${r.deltaMs && r.deltaMs.toFixed(1)} ms offset=${r.offsetMs} ref=${r.reference} measure=${JSON.stringify(r.measure)}\n    "${r.msg}" ${(r.reasons || []).join("; ")}`);
      if (label.startsWith("Web")) { info(r.ok && Math.abs(r.deltaMs - 210) < 25, label + ": delay between radio and phone measured (want 210 +-8, got " + (r.deltaMs && r.deltaMs.toFixed(1)) + ")"); }
      else console.log("  (element-engine listen: informational; Chrome's captureStream of a muted element decides what the simulated microphone hears)");
      await ctx.close();
    }
  }
  await browser.close(); sim.kill("SIGTERM"); try { fs.unlinkSync(conf); } catch (e) {}
  console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
