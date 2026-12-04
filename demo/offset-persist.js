#!/usr/bin/env node
// Delay-fix slider persistence: per engine, old key migrates to "element", element value restored on reload.
// 0.6.9: Web Audio offsets are SESSION-ONLY (never written, never restored; the old key is deleted); only a verified total survives a refresh.
"use strict";
const { spawn } = require("child_process"); const path = require("path"), fs = require("fs"), os = require("os");
const { chromium } = require("playwright-core");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(__dirname, ".."), PORT = +arg("port", "8770");
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
(async () => {
  const conf = path.join(os.tmpdir(), `off-${process.pid}.conf`); fs.writeFileSync(conf, `Port = "${PORT}"\nGlobalOffsetMs = "0"\n`);
  const sim = spawn(path.join(ROOT, "harness/fpp-sim"), ["--config", conf, "--media", path.join(ROOT, "harness/media"), "--repo", ROOT, "--truth-port", String(PORT + 1)], { stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((res) => { let l = ""; sim.stderr.on("data", (d) => { l += d; if (l.includes("SIM_READY")) res(); }); });
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
  let fails = [];
  const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };
  const ctx = await b.newContext({ userAgent: ANDROID }); const page = await ctx.newPage();
  const url = (q) => `http://127.0.0.1:${PORT}/${q}`;
  const state = () => page.evaluate(() => ({ v: document.getElementById("offv").dataset.ms, t: document.getElementById("offv").textContent,
    ls: Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("phonesync.offsetMs")).map((k) => [k, localStorage.getItem(k)])),
    path: window.phonesync.client.diagnostics().path, uo: window.phonesync.client.userOffsetSec }));
  await page.goto(url("?engine=element")); await page.evaluate(() => { localStorage.clear(); localStorage.setItem("phonesync.offsetMs", "120"); });
  await page.goto(url("?engine=element")); let s = await state();
  check(s.v === "120" && s.t === "+120 ms" && Math.abs(s.uo - 0.12) < 1e-9, `old key migrates to element and slider shows it on load (${s.v}, engine offset ${s.uo})`);
  check(!("phonesync.offsetMs" in s.ls) && s.ls["phonesync.offsetMs.element"] === "120", "old key removed, element key set");
  await page.goto(url("?engine=webaudio")); s = await state();
  check(s.path === "webaudio" && s.v === "0" && s.uo === 0, `Web Audio does not inherit the element offset (path ${s.path}, slider ${s.v})`);
  const hidden0 = await page.evaluate(() => document.getElementById("offpanel").hidden);
  check(!hidden0, "the +/- buttons are always visible (tuning by ear is the main path since 0.6.5)");
  check((await state()).t === "0 ms" && await page.evaluate(() => document.getElementById("offdef").textContent.includes("default")), "shows '0 ms · default'");
  await page.click("[data-d='50']"); await page.click("[data-d='-5']"); await page.click("[data-d='-5']"); await page.click("[data-d='-5']"); await page.click("[data-d='-5']"); await page.click("[data-d='-5']");
  check((await state()).t === "+25 ms", "label reads +25 ms");
  await page.goto(url("?engine=webaudio")); s = await state();
  check(s.v === "0" && s.uo === 0 && !("phonesync.offsetMs.webaudio" in s.ls), `0.6.9: an unverified Web Audio change is not saved and not restored after a reload (${s.v})`);
  await page.evaluate(() => localStorage.setItem("phonesync.offsetMs.webaudio", "165")); await page.goto(url("?engine=webaudio")); s = await state();
  check(s.v === "0" && s.uo === 0 && !("phonesync.offsetMs.webaudio" in s.ls), `0.6.9: an old saved Web Audio offset (165) is deleted on load and not applied (${s.v})`);
  await page.click("[data-d='50']"); await page.click("#offreset"); s = await state();
  check(s.v === "0" && s.t === "0 ms" && s.uo === 0 && !("phonesync.offsetMs.webaudio" in s.ls), "Reset to 0 works");
  await page.goto(url("?engine=element")); s = await state();
  check(s.v === "120" && s.path === "element", `element offset untouched (${s.v})`);
  await b.close(); sim.kill("SIGTERM"); fs.unlinkSync(conf);
  console.log(fails.length ? "RESULT: FAIL" : "RESULT: PASS"); process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
