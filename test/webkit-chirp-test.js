// WebKit real browser audio-graph test. Synthetic loopback, NOT physical microphone/speaker.
"use strict";
const { webkit } = require("playwright");
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../www");
const server = http.createServer((req, res) => {
  const name = req.url === "/calibrate.js" ? "calibrate.js" : req.url === "/auto-sync.js" ? "auto-sync.js" : null;
  res.setHeader("Content-Type", name ? "text/javascript" : "text/html");
  res.end(name ? fs.readFileSync(path.join(root, name)) : '<!doctype html><button id="run">Run</button><script src="/calibrate.js"></script><script src="/auto-sync.js"></script>');
});
(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await webkit.launch({headless:true});
    console.log("WebKit version:", browser.version(), "host:", process.platform);
    for (const mode of ["graph", "element", "silence"]) {
      const page = await browser.newPage();
      page.on("pageerror", e => console.log("PAGE ERROR:", e.message));
      await page.goto("http://127.0.0.1:" + server.address().port);
      await page.evaluate(mode => {
        document.querySelector("#run").onclick = () => {
          window.testResult = (async () => {
            const AC = window.AudioContext || window.webkitAudioContext;
            const ctx = new AC({sampleRate:44100});
            let rec, url, element, source;
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            try {
              await ctx.resume();
              const rate = ctx.sampleRate;
              const train = XLCal.makeSignal("sweep120", rate);
              const delay = ctx.createDelay(1); delay.delayTime.value = .12;
              const input = ctx.createGain(); input.gain.value = .5;
              input.connect(delay);
              rec = await XLAutoSync.startRecorder(ctx, null, delay);
              await sleep(250);
              if (mode === "element") {
                element = new Audio(); element.setAttribute("playsinline", "");
                url = XLAutoSync.wavUrl(train.samples, rate);
                source = ctx.createMediaElementSource(element);
                source.connect(input); element.src = url;
                await element.play();
              } else if (mode === "graph") {
                source = ctx.createBufferSource();
                const buf = ctx.createBuffer(1, train.samples.length, rate);
                buf.getChannelData(0).set(train.samples);
                source.buffer = buf; source.connect(input);
                source.start(ctx.currentTime + .1);
              } else {
                source = ctx.createConstantSource(); source.offset.value = 0;
                source.connect(input); source.start();
              }
              await sleep((train.durationSec + 1.5)*1000);
              const a = XLAutoSync.assemble(rec);
              const m = XLCal.locateTrain(a.samples, rate, train, {searchLo:0, searchHi:rate*2});
              return {mode, rate, recorder:rec.kind, workletError:rec.workletError, seconds:a.samples.length/rate, gaps:a.gaps, gapMs:a.gapMs, peak:XLCal.peakLevel(a.samples), detected:m.ok, bursts:m.nBursts, reasons:m.reasons, sessionAPI:!!navigator.audioSession, outputTimestamp:typeof ctx.getOutputTimestamp};
            } finally {
              if (element) element.pause();
              if (url) URL.revokeObjectURL(url);
              if (rec) rec.stop();
              await ctx.close();
            }
          })().catch(e => ({mode,error:String(e),stack:e.stack}));
        };
      }, mode);
      await page.click("#run");
      const result = await page.evaluate(() => window.testResult);
      console.log(JSON.stringify(result));
      assert.ok(!result.error, mode + ": " + result.error);
      assert.equal(result.recorder,"worklet");
      assert.ok(result.seconds > 2, "recorder produced usable duration");
      assert.equal(result.detected, mode !== "silence", "unexpected chirp detection for " + mode);
      await page.close();
    }
    console.log("PASS: WebKit synthetic audio graph and element chirp capture; silence rejected.");
  } finally {
    if(browser) await browser.close();
    server.close();
  }
})().catch(e => {console.error(e); process.exitCode=1;});
