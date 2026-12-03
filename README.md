# fpp-phone-sync

Show audio on visitors' phones, in sync with your lights. **Fully local**: no cloud, no app, no audio upload.
A local alternative to PulseMesh for Falcon Player (FPP) **9.5 and newer**.

**Status: prototype (v0.4.1).** Compiles against FPP 9.5.3 and current master, passes the simulated end-to-end tests, and has been run inside a **real FPP 9.5.3 fppd** (Docker on x86). Headless Chrome phones settled within about **5 ms** (median) of fppd position. **Not yet tested on a real Pi, UniFi guest network, or physical phones.** See `demo/`.

## How it works
- An FPP C++ plugin registers as a **MultiSyncPlugin**, the same pattern as fpp-LoRa. It gets every media and sequence
  sync callback inside fppd, on a player (`Send*`) or a remote (`Received*`).
- It turns them into a timeline anchor ("song X was at 12.345 s at server time T") and pushes it over a **WebSocket**
  served by the plugin's own small web server (default port **8099**). The same server provides the **web player** and
  your existing **music files** (`<media>/music`, with HTTP Range).
- The phone estimates the clock offset with NTP-style pings, seeks to the current position, then keeps locked with
  gentle **playbackRate** nudges (hard seek if more than about 120 ms off). A **delay slider** handles Bluetooth or the car.
- Visitors scan a **QR code** (printable sign at `http://<fpp>:8099/qr.html`).

## Two ways to run it
| Setup | Who serves phones | When |
|---|---|---|
| **FPP + Home Assistant add-on** (recommended when the show Pi is on Wi-Fi) | `ha-addon/phonesync` on a wired HA box: player, audio, WebSocket, **HTTPS/wss** | The plugin on the show Pi only forwards timing (`ForwardTo`, ~5 KB/s) |
| **Plugin only** | The plugin on the FPP itself (port 8099) | Wired FPP, small crowds, quick start |

Add-on setup, HTTPS (Let's Encrypt/DuckDNS via DNS-01) and name-based guest access are in
`ha-addon/phonesync/DOCS.md` and **`docs/08-ha-addon-https-dns.md`**. The add-on can also run without the plugin, from
plain FPP MultiSync, but with coarser timing.

## Install (on FPP)
Until it is listed in the Plugin Manager: Content Setup → Plugin Manager → install from the URL of this repo's
`pluginInfo.json`. Or by hand:
```bash
cd /home/fpp/media/plugins && git clone https://github.com/bcarriveau/xlisten.git && cd xlisten && bash scripts/fpp_install.sh
```
On FPP 9.x, restart fppd afterwards (the plugin ships `callbacks.sh`, which fppd needs in order to `dlopen` the library). Then:
1. On the **player**, enable *Send MultiSync* (Status/Control → MultiSync), or run the plugin on a **remote**.
2. Put matching audio in the music folder: the playlist's media file, or `<sequence-name>.mp3` for sequence-only entries.
3. Open *Status → Phone Sync* for the visitor link, connected-phone count and QR sign.
Settings (*Content Setup → Phone Sync*): `Port`, `GlobalOffsetMs`, `Enabled`, `ForwardTo` (`<HA-IP>:32399` for the
add-on), `ServeLocally` (turn off when the add-on serves the phones).

## Repo layout
| Path | What |
|---|---|
| `src/FPPPhoneSync.cpp` | plugin glue: FPP 9.5/10+ API guards, MultiSyncPlugin overrides |
| `src/SyncCore.*` | callbacks → anchor/epoch, JSON protocol, ping/pong (no deps, unit-testable) |
| `src/MiniServer.*` | dependency-free HTTP/1.1 + WebSocket server (poll thread, Range, keep-alive) |
| `src/Forward.h` | `PSYN` UDP relay format: plugin → standalone server |
| `server/` | `phonesync-server`: standalone server (relay or plain MultiSync in, phones out), used by the HA add-on |
| `ha-addon/` | Home Assistant add-on repository (`phonesync/`: config, Dockerfile, nginx TLS, `run.sh`, DOCS) |
| `www/` | `index.html` player, `welcome.html` portal landing/hand-off, `sync-engine.js` (sync controller), `qr.html` sign, `qrcode.js` (MIT, K. Arase) |
| `harness/` | `fpp-sim`: runs the real plugin with simulated or real-UDP MultiSync; shims for FPP 10+ and 9.5 API shapes |
| `test/` | headless end-to-end sync test, 300-client stress test |
| `tools/` | fake MultiSync UDP sender, test-audio generator |
| `docs/` | **`07-unifi-guest-setup.md` (guest Wi-Fi on UniFi)**, **`08-ha-addon-https-dns.md`**, **`09-auto-calibration-plan.md`**, research, version differences, architecture, testing, network/QR/captive portal, next steps |
| `demo/` | Docker FPP 9.5.3 demo, measurement script, screenshots, one-command `run-demo.sh` |
| `pluginInfo.json`, `Makefile`, `scripts/`, `menu.inc`, `*.php` | standard FPP plugin packaging |

## Demo (real fppd 9.5.3 in Docker)
```bash
demo/run-demo.sh
```
Builds/starts an FPP 9.5.3 container, installs the plugin, plays a click-track playlist, and measures sync error of headless Chrome players against fppd MultiSync position. Numbers, chart and screenshots: `demo/README.md`.

## Quick test without FPP
```bash
tools/make-test-media.sh && make -C harness
node test/headless-sync-test.js && node test/headless-sync-test.js --sim harness/fpp-sim-9
node test/stress-clients.js 300
make -C server && node test/headless-sync-test.js --server     # phones on the standalone server, timing relayed from the plugin
node test/controller-sim-test.js                                # fast fake-clock controller test (element + Web Audio models)
node test/webaudio-player-test.js                               # screen-off recovery, stream-route latency, memory, fallback
(cd demo && node browser-smoke.js)                              # real headless Chrome: element and ?engine=webaudio paths
test/addon-sources-in-sync.sh                                   # HA add-on's vendored sources are current
```

## Music licensing
Playing music to the public on phones is a public performance, like FM. You are responsible for any licences.

## License
TODO (Bill to choose; all code here is original apart from `www/qrcode.js`, which is MIT).
