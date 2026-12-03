// 0.6.2: the microphone track's state must be read BEFORE we stop it (stopping sets readyState "ended" at once).
// Uses Chrome's REAL getUserMedia / track.stop() with a fake capture device, so the browser's own behaviour is what is tested.
//   NODE_PATH=demo/node_modules node demo/mic-track-state-test.js [--chrome /usr/bin/google-chrome]
const { chromium } = require("playwright-core"), { spawn } = require("child_process"), path = require("path");
const ROOT = path.resolve(__dirname, ".."), PORT = 8917, arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
let fails = 0; const check = (ok, m) => { console.log((ok ? "  ok: " : "  FAIL: ") + m); if (!ok) fails++; };
(async () => {
  const srv = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1"], { cwd: path.join(ROOT, "www"), stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch({ executablePath: arg("chrome", "/usr/bin/google-chrome"), args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const page = await (await browser.newContext({ permissions: ["microphone"] })).newPage();
  page.on("pageerror", (e) => console.log("  [pageerror] " + e));
  await page.goto(`http://127.0.0.1:${PORT}/status.html`);
  const OLD = arg("old", null);   // --old <file>: run the same checks against another auto-sync.js (to show the old bug)
  if (OLD) await page.route("**/auto-sync.js", (route) => route.fulfill({ path: OLD, contentType: "text/javascript" }));
  for (const f of ["calibrate.js", "auto-sync.js"]) await page.addScriptTag({ url: `http://127.0.0.1:${PORT}/${f}` });
  const scenario = (kind) => page.evaluate(async (kind) => {
    const A = new XLAutoSync.AutoSync({ getOffsetMs: () => 0, setOffsetMs() {} });
    A._routeVerifiable = () => true;   // (no AudioContext in this unit-style test)
    const mic = await A._openMic();
    const tr = mic.stream.getAudioTracks()[0];
    const rt = { before: { med: 75 }, open: { med: 75 }, after: { med: 75 }, eventsBefore: 0, eventsDuring: 0, why: [] };
    rt.micDeviceId = tr.getSettings().deviceId;
    tr.addEventListener("ended", () => { if (!mic.closing) rt.micEndedEarly = true; });
    if (kind === "dropped") { tr.stop(); await new Promise((r) => setTimeout(r, 50)); }          // the browser/system ended it early
    if (kind === "otherid") rt.micDeviceId = "some-other-microphone";                             // started on one mic, a different one at the end
    if (kind === "shift") rt.after = { med: 145 };                                                // output delay moved by 70 ms
    const before = { readyState: tr.readyState };
    if (A._micState) rt.micEnd = A._micState(mic);            // what run() does: BEFORE closing
    A._closeMic(mic);
    await new Promise((r) => setTimeout(r, 50));
    A._evalRoute(rt, [{ latMedMs: rt.after.med, latMaxMs: rt.after.med, latMinMs: rt.after.med }], mic);
    return { endedAfterClose: tr.readyState, liveBeforeClose: before.readyState, trackLost: !!rt.trackLost, changed: rt.changed, why: rt.why, settingsLine: XLAutoSync.AutoSync.settingsLine ? XLAutoSync.AutoSync.settingsLine(mic.settings) : "" };
  }, kind);
  let r = await scenario("clean");
  console.log("  clean: " + JSON.stringify(r));
  check(r.endedAfterClose === "ended", "Chrome really marks the track 'ended' once we stop it (that is why checking afterwards was wrong)");
  check(!r.trackLost && !r.changed, "clean run: NOT reported as 'the microphone stopped or switched'");
  r = await scenario("dropped"); check(r.trackLost && r.changed && /stopped or switched/.test(r.why.join()), "a mic that ended early is still rejected");
  r = await scenario("otherid"); check(r.trackLost && r.changed, "a changed microphone id is still rejected");
  r = await scenario("shift"); check(!r.trackLost && r.changed && /70 ms|changed by/.test(r.why.join()), "a 70 ms output shift is still rejected (" + r.why.join(" | ").slice(0, 80) + ")");
  await browser.close(); srv.kill();
  console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
