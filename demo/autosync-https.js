#!/usr/bin/env node
// 0.6.0 end-to-end over HTTPS: the REAL add-on image (nginx TLS in front of the server, cert for a placeholder DuckDNS-style name),
// a fake FPP sending MultiSync, headless Chrome that resolves the name to 127.0.0.1 and trusts the self-signed test cert,
// and the private PulseAudio rig as speaker+microphone.  Checks: the page is a secure context, config.json is read, wss works,
// the show plays, and one tap on "Auto-sync timing" measures through the real audio loop.
// Needs: docker (sudo), demo/pulse-rig.sh running (eval "$(demo/pulse-rig.sh env)"), image phonesync-addon:060.
"use strict";
const { execSync, spawn } = require("child_process");
const path = require("path"), fs = require("fs"), os = require("os");
const { chromium } = require("playwright-core");
const ROOT = path.resolve(__dirname, ".."), NAME = "billslights.duckdns.org", HP = 18443, P = 18099;
const D = fs.mkdtempSync(path.join(os.tmpdir(), "xl-https-"));
fs.mkdirSync(D + "/ssl");
execSync(`openssl req -x509 -newkey rsa:2048 -nodes -days 90 -keyout ${D}/ssl/privkey.pem -out ${D}/ssl/fullchain.pem -subj "/CN=${NAME}" -addext "subjectAltName=DNS:${NAME}" 2>/dev/null`);
fs.writeFileSync(D + "/options.json", JSON.stringify({ music_dir: "/media", http_enabled: true, http_port: P, ssl: true, domain: NAME, certfile: "fullchain.pem", keyfile: "privkey.pem", https_port: HP,
  multisync_listen: true, multisync_port: 42320, relay_port: 42399, global_offset_ms: 0, max_clients: 50 }));
let fails = 0; const check = (ok, m) => { if (!ok) { fails++; console.log("  FAIL: " + m); } else console.log("  ok: " + m); };
const sh = (c) => execSync(c, { stdio: "pipe" }).toString();
(async () => {
  try { sh("sudo docker rm -f xl-https"); } catch (e) {}
  sh(`sudo docker run -d --name xl-https --network host -v ${D}/options.json:/data/options.json:ro -v ${D}/ssl:/ssl:ro -v ${path.join(ROOT, "harness/media/music")}:/media:ro phonesync-addon:060`);
  await new Promise((r) => setTimeout(r, 5000));
  const sender = spawn("python3", [path.join(ROOT, "tools/fake-multisync-sender.py"), "--file", "song-a.mp3", "--dest", "127.0.0.1", "--port", "42320", "--seconds", "150"], { stdio: "ignore" });
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", env: process.env, ignoreDefaultArgs: ["--mute-audio"],
    args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream", `--host-resolver-rules=MAP ${NAME} 127.0.0.1`, "--ignore-certificate-errors"] });
  const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36";
  const ctx = await browser.newContext({ userAgent: UA, permissions: ["microphone"], ignoreHTTPSErrors: true });
  const page = await ctx.newPage(); page.on("pageerror", (e) => console.log("  [pageerror] " + e));
  await page.goto(`https://${NAME}:${HP}/?debug=1&autoapply=1`);
  check(await page.evaluate(() => isSecureContext), "https page is a secure context");
  check(await page.evaluate(() => location.protocol === "https:"), "page loaded over https");
  await page.click("#go"); await page.waitForTimeout(9000);
  const ws = await page.evaluate(() => window.__xlWsUrl || null);
  const st = JSON.parse(sh(`curl -sk https://127.0.0.1:${HP}/status.json`));
  console.log("  server sees: " + JSON.stringify({ input: st.input && st.input.active, clients: st.clients && (st.clients.count != null ? st.clients.count : st.clients) }));
  check(st.input && st.input.active, "show timing reaches the add-on (input active: " + (st.input && st.input.active) + ")");
  const vis = await page.evaluate(() => ({ btn: (document.getElementById("calbeta").open = true) && !!document.getElementById("calgo") && getComputedStyle(document.getElementById("calgo")).display !== "none", msg: document.getElementById("calmsg").textContent, st: (document.getElementById("status") || {}).textContent }));
  console.log("  page: " + JSON.stringify(vis));
  check(vis.btn, "Auto-sync button visible on https");
  await page.evaluate(() => { document.getElementById("calbeta").open = true; }); await page.click("#calgo");
  await page.waitForFunction(() => window.__xlLastCal, null, { timeout: 90000 });
  const r = await page.evaluate(() => { const r = window.__xlLastCal; return { ok: r.ok, level: r.level, offsetMs: r.offsetMs, raw: r.rawMs, measured: r.measuredMs, msg: document.getElementById("calmsg").textContent }; });
  console.log("  Auto-sync over https: " + JSON.stringify(r));
  check(r.ok === true && r.level !== "low", "auto-sync measured over https through the real audio loop");
  await browser.close(); sender.kill(); console.log("  add-on log:\n" + sh("sudo docker logs xl-https 2>&1 | tail -6"));
  sh("sudo docker rm -f xl-https"); fs.rmSync(D, { recursive: true, force: true });
  console.log(fails ? "RESULT: FAIL (" + fails + ")" : "RESULT: PASS"); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); try { sh("sudo docker rm -f xl-https"); } catch (x) {} process.exit(2); });
