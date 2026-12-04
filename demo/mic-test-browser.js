#!/usr/bin/env node
// Real-browser test of the stand-alone microphone test page (www/mic-test.html, 0.6.10) and of the once-per-AudioContext worklet registration.
// Headless Chrome; the "room" is the page's own test hook (window.__xlMicSim): the signal the page plays goes through a delay + noise into the
// "microphone" stream, so this tests the page, the detection per signal, the stage report, the canvases, strict-constraint handling and
// the duplicate-worklet fix.  It does NOT test a real phone's microphone.
// Usage: NODE_PATH=demo/node_modules node demo/mic-test-browser.js [--chrome /usr/bin/google-chrome] [--www www] [--dupcheck-only]
//   --www /tmp/old-www --dupcheck-only   runs only the duplicate-registration check against another tree (e.g. 0.6.9) to show the old behaviour
"use strict";
const http = require("http"), path = require("path"), fs = require("fs");
const { chromium } = require("playwright-core");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const WWW = path.resolve(arg("www", path.join(__dirname, "..", "www")));
let fails = 0; const check = (c, m) => { console.log((c ? "  ok: " : "  FAIL: ") + m); if (!c) fails++; };
const MIME = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };
const srv = http.createServer((q, r) => { const p = path.join(WWW, q.url.split("?")[0] === "/" ? "index.html" : q.url.split("?")[0].slice(1)); fs.readFile(p, (e, d) => { if (e) { r.statusCode = 404; r.end("nf"); } else { r.setHeader("Content-Type", MIME[path.extname(p)] || "application/octet-stream"); r.end(d); } }); });
// Spec behaviour of a second registerProcessor() with the same name: the module fails (NotSupportedError).  Chrome 156 desktop is lenient, so emulate the strict browser.
const STRICT_WORKLET = () => { const seen = new WeakMap(); const o = AudioWorklet.prototype.addModule; window.__addModuleCalls = 0;
  AudioWorklet.prototype.addModule = function (u, opt) { window.__addModuleCalls++; const n = (seen.get(this) || 0) + 1; seen.set(this, n);
    if (n > 1) return Promise.reject(new DOMException("A class with name 'xl-rec' is already registered.", "NotSupportedError")); return o.call(this, u, opt); }; };

(async () => {
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const PORT = srv.address().port, URL = `http://127.0.0.1:${PORT}/mic-test.html`;
  const browser = await chromium.launch({ executablePath: arg("chrome", "/usr/bin/google-chrome"), args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
  const mk = async (init, ua, url) => { const c = await browser.newContext(ua ? { userAgent: ua } : {}); const page = await c.newPage(); page.errs = []; page.on("pageerror", (e) => { page.errs.push(String(e)); console.log("  [pageerror] " + e); });
    for (const i of [].concat(init || [])) await page.addInitScript(i.fn, i.arg); await page.goto(url || URL); return { c, page }; };

  console.log("duplicate AudioWorklet registration (strict-spec browser emulated)");
  {
    const { c, page } = await mk([{ fn: STRICT_WORKLET }], null, `http://127.0.0.1:${PORT}/${fs.existsSync(path.join(WWW, "mic-test.html")) ? "mic-test.html" : "index.html"}`);
    const r = await page.evaluate(async () => {
      const ctx = new AudioContext(), out = [], dst = ctx.createMediaStreamDestination();
      for (let i = 0; i < 3; i++) { const rec = await XLAutoSync.startRecorder(ctx, dst.stream); out.push({ kind: rec.kind, err: rec.workletError || null }); await new Promise((r) => setTimeout(r, 150)); rec.stop(); }
      return { out, calls: window.__addModuleCalls, loads: XLAutoSync.workletLoads };
    });
    console.log("  three consecutive recordings on one AudioContext: " + JSON.stringify(r));
    if (process.argv.includes("--dupcheck-only")) { console.log("  (informational) kinds: " + r.out.map((o) => o.kind).join(", ") + "; addModule calls " + r.calls); await browser.close(); srv.close(); process.exit(0); }
    check(r.out.every((o) => o.kind === "worklet" && !o.err), "all three recordings use the AudioWorklet recorder (no fallback)");
    check(r.calls === 1, "addModule() was called once for the context, not once per recording (" + r.calls + ")");
    await c.close();
  }

  console.log("strict microphone constraints (stubbed getUserMedia)");
  {
    const { c, page } = await mk();
    const r = await page.evaluate(async () => {
      const ctx = new AudioContext(), seen = []; const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      const stub = (mode) => { navigator.mediaDevices.getUserMedia = async (cst) => { seen.push(JSON.stringify(cst.audio)); const ex = cst.audio.echoCancellation && cst.audio.echoCancellation.exact === false;
        if (ex && mode === "refuse") { const e = new Error("Constraint could not be satisfied"); e.name = "OverconstrainedError"; e.constraint = "echoCancellation"; throw e; }
        if (mode === "denied") { const e = new Error("denied"); e.name = "NotAllowedError"; throw e; }
        return ctx.createMediaStreamDestination().stream; }; };
      const res = {};
      stub("refuse"); const a = await XLAutoSync.getMic({}, true); res.refuse = { info: a.info, tries: seen.length, first: seen[0], second: seen[1] };
      seen.length = 0; stub("accept"); const b = await XLAutoSync.getMic({}, true); res.accept = { info: b.info, tries: seen.length };
      seen.length = 0; const n = await XLAutoSync.getMic({}, false); res.normal = { info: n.info, tries: seen.length, first: seen[0] };
      stub("denied"); try { await XLAutoSync.getMic({}, true); res.denied = "no error"; } catch (e) { res.denied = e.name; }
      res.report = XLAutoSync.micReport(a.info, { echoCancellation: true, noiseSuppression: false, autoGainControl: true });
      return res;
    });
    check(r.refuse.info.ok === false && r.refuse.info.error.name === "OverconstrainedError" && r.refuse.info.error.constraint === "echoCancellation", "a refused {exact:false} is reported as OverconstrainedError on echoCancellation");
    check(r.refuse.tries === 2 && /"exact":false/.test(r.refuse.first) && !/exact/.test(r.refuse.second), "...then the plain request is made (" + r.refuse.second + ")");
    check(r.accept.info.ok === true && r.accept.tries === 1, "an accepted strict request is one call");
    check(r.normal.tries === 1 && !/exact/.test(r.normal.first), "normal mode asks plain false (" + r.normal.first + ")");
    check(r.denied === "NotAllowedError", "a permission refusal is NOT treated as a constraint problem (thrown as " + r.denied + ")");
    check(/REFUSED \(OverconstrainedError on echoCancellation\)/.test(r.report) && /echoCancellation true/.test(r.report), "report line: " + r.report);
    await c.close();
  }

  console.log("page in a simulated room, strict-spec worklet");
  const SIM = { delayMs: 180, noise: 0.01, gain: 0.5, settings: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 } };
  {
    const { c, page } = await mk([{ fn: STRICT_WORKLET }, { fn: (s) => { window.__xlMicSim = s; }, arg: SIM }]);
    const env = await page.textContent("#env"); check(/AudioWorklet/.test(env) && /secure context   yes/.test(env), "environment block lists the features and the secure context");
    await page.selectOption("#sig", "all"); await page.selectOption("#mic", "strict");
    await page.click("#bSelf");
    await page.waitForFunction(() => window.__xlMicTestLast && window.__xlMicTestLast.mode === "self", null, { timeout: 90000 });
    let R = await page.evaluate(() => { const r = window.__xlMicTestLast; return { recKind: r.recKind, worklet: r.workletError, det: r.det.map((d) => ({ n: d.name, s: d.status, b: d.nBursts, arr: d.arrivalSec, z: d.trainZ, snr: d.snrDb })), live: r.stats.live, cap: r.cap, strict: r.strictInfo, claim: r.claimMs, settings: r.settings, report: r.report }; });
    console.log("  run 1: " + JSON.stringify(R.det) + " claim " + R.claim + " recorder " + R.recKind);
    check(R.live && R.recKind === "worklet", "stage 1 live, worklet recorder");
    check(R.det.length === 3 && R.det.every((d) => d.s === "FOUND" && d.b >= 7), "all three signals FOUND with >= 7/8 beeps in the simulated room");
    check(R.det.every((d) => d.arr * 1000 > 150 && d.arr * 1000 < 400), "arrival about the simulated 180 ms + recorder path: " + R.det.map((d) => Math.round(d.arr * 1000)).join(" / ") + " ms");
    check(R.strict && R.strict.strict === true, "strict request recorded in the report");
    check(R.cap && (R.cap.available ? R.cap.per.length === 3 : !!R.cap.why), "capture-timestamp analysis reported: " + (R.cap.available ? R.cap.per.map((p) => p.name + ":" + (p.ok ? "found" : p.why)).join(", ") : R.cap.why));
    check(/stage 1 samples/.test(R.report) && /stage 4 applied  N\/A/.test(R.report) && /granted settings/.test(R.report), "text report has the four stages and the granted settings");
    const px = await page.evaluate(() => [...document.querySelectorAll("#results canvas")].map((cv) => { const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 0; i < d.length; i += 4 * 17) if (d[i] > 20 || d[i + 1] > 20 || d[i + 2] > 40) n++; return n; }));
    check(px.length === 2 && px.every((n) => n > 200), "waveform and spectrogram canvases are drawn (" + px.join(", ") + " lit samples)");
    check(await page.evaluate(() => /download=/.test(document.querySelector("#results a.dl").outerHTML) && document.querySelector("#results a.dl").href.startsWith("blob:")), "WAV download link present");
    // second run on the same page: the worklet must still be used (the old code re-registered the module and fell back here on a strict browser)
    await page.click("#bSelf"); await page.waitForFunction(() => window.__xlMicTestLast && window.__xlMicTestLast.no === 2, null, { timeout: 90000 });
    const R2 = await page.evaluate(() => ({ kind: window.__xlMicTestLast.recKind, we: window.__xlMicTestLast.workletError, det: window.__xlMicTestLast.det.map((d) => d.status), loads: XLAutoSync.workletLoads, calls: window.__addModuleCalls }));
    check(R2.kind === "worklet" && !R2.we && R2.det.every((s) => s === "FOUND") && R2.loads === 1 && R2.calls === 1, "second consecutive recording also uses the worklet and detects all three (module loaded " + R2.calls + "x)");
    // voice test
    await page.click("#bVoice"); await page.waitForFunction(() => window.__xlMicTestLast && window.__xlMicTestLast.mode === "voice", null, { timeout: 30000 });
    const V = await page.evaluate(() => ({ live: window.__xlMicTestLast.stats.live, kind: window.__xlMicTestLast.recKind })); check(V.live && V.kind === "worklet", "voice test: noise floor of the simulated room counts as live samples");
    await c.close();
  }

  console.log("listen mode: a second phone (simulated) plays the long sweep");
  {
    const { c, page } = await mk([{ fn: (s) => { window.__xlMicSim = s; }, arg: Object.assign({}, SIM, { playDuringListen: true }) }]);
    await page.selectOption("#sig", "sweep400"); await page.fill("#lsec", "60"); await page.click("#bListen");
    await page.waitForFunction(() => window.__xlMicTestLast && window.__xlMicTestLast.mode === "listen", null, { timeout: 90000 });
    const L = await page.evaluate(() => { const r = window.__xlMicTestLast; return { det: r.det.map((d) => ({ n: d.name, s: d.status, b: d.nBursts, lag: d.lagSec })), live: r.stats.live, where: r.det[0].where }; });
    console.log("  " + JSON.stringify(L)); check(L.det.length === 1 && L.det[0].s === "FOUND" && L.det[0].b >= 7 && Math.abs(L.det[0].lag - 1.18) < 0.25, "sweep400 found in the whole-recording search (starts ~1.2 s in)");
    await c.close();
  }

  console.log("dead microphone (digital silence) and a refused strict request, page without simulation");
  {
    const { c, page } = await mk([{ fn: () => { const ctxs = []; navigator.mediaDevices.getUserMedia = async (cst) => { if (cst.audio.echoCancellation && cst.audio.echoCancellation.exact === false) { const e = new Error("no"); e.name = "OverconstrainedError"; e.constraint = "autoGainControl"; throw e; }
      const ac = new AudioContext(); ctxs.push(ac); return ac.createMediaStreamDestination().stream; }; } }]);
    await page.selectOption("#mic", "strict"); await page.click("#bVoice");
    await page.waitForFunction(() => window.__xlMicTestLast, null, { timeout: 30000 });
    const D = await page.evaluate(() => ({ live: window.__xlMicTestLast.stats.live, report: window.__xlMicTestLast.report, status: document.getElementById("status").textContent }));
    check(D.live === false, "a silent stream fails stage 1 (samples received)");
    check(/REFUSED: OverconstrainedError \(constraint autoGainControl\)/.test(D.report), "the report says the strict request was REFUSED and which constraint");
    console.log("  status line: " + D.status); await c.close();
  }

  console.log("Firefox-like browser: no MediaStreamTrackProcessor, no getOutputTimestamp");
  {
    const { c, page } = await mk([{ fn: () => { delete window.MediaStreamTrackProcessor; delete AudioContext.prototype.getOutputTimestamp; } }, { fn: (s) => { window.__xlMicSim = s; }, arg: SIM }],
      "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0");
    const env = await page.textContent("#env"); check(/NOT supported/.test(env) && /normal on Firefox/.test(env), "environment block explains the missing features for Firefox");
    await page.selectOption("#sig", "sweep120"); await page.click("#bSelf"); await page.waitForFunction(() => window.__xlMicTestLast, null, { timeout: 60000 });
    const F = await page.evaluate(() => ({ det: window.__xlMicTestLast.det[0].status, cap: window.__xlMicTestLast.cap, claim: window.__xlMicTestLast.claimMs }));
    check(F.det === "FOUND" && F.cap.available === false && /not supported/.test(F.cap.why), "detection still works; capture-timestamp part is skipped with a reason (" + F.cap.why + "), claim " + F.claim);
    check(page.errs.length === 0, "no page errors"); await c.close();
  }
  await browser.close(); srv.close();
  console.log(fails ? "\n" + fails + " FAILED" : "\nmic-test browser checks passed"); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
