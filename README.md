# xListen (FPP Phone Sync)

Show audio on visitors' phones, synchronized with Falcon Player (FPP) 9.5 and newer. Scan a QR code and listen in a browser — no visitor app, account, cloud audio service or subscription. Local Wi-Fi is the default; optional cellular access uses the Home Assistant add-on, a trusted HTTPS certificate and a restricted port forward.

## Current development release — 0.6.43 (experimental branch)

FPP plugin 0.5.0; Home Assistant add-on/standalone server 0.6.43. **Install the FPP plugin first.** HA is optional. Plugin-only mode serves audio and timing locally over HTTP; microphone calibration needs a separate trusted HTTPS front end in that mode.

| Feature | Status |
|---|---|
| FPP relay / HA player | Used on the maintainer's show network; PSYN v2 carries timing, not audio. |
| HA music import | First full import copied 14 files, including MP3/M4A and names with spaces. Repeat imports and nested/dynamic playlists need further field validation. |
| Android Chrome | Web Audio default, standard-player fallback; real phone/Bluetooth and wired Android Auto tests. |
| Auto-sync | Saved phone baseline, session-only car timing, explicit reversible trial if browser readings conflict. |
| Cellular | Playback and audible synchronization confirmed in a wired phone-to-PC test. Wireless Android Auto, CarPlay, long-run drift and WAN security acceptance checks remain open. |
| iPhone/iPad | Standard player by default; physical iPhone testing pending. Microphone fallback may advise rather than auto-apply. |
| HTTPS | Trusted DuckDNS certificate used in field testing. Local-only needs no WAN port forward; optional public listener is separate. |
| Diagnostics | Local status page, timing log, per-phone telemetry, calibration Details and optional WAV export. |

### Start here

- [Installation and music import](phonesync/DOCS.md)
- [HTTPS and guest DNS](docs/19-https-duckdns-and-guest-dns.md)
- [Optional cellular access](docs/21-cellular-access.md)
- [Auto-sync instructions and technical history](docs/20-chirp-calibration.md)
- [Field results and merge checklist](docs/22-release-validation.md)

### Screenshots and interface

These original player/status screenshots are **historical simulated Chromium captures**, not physical Android or iPhone screenshots. The older guided calibration screenshots in `docs/images/` predate the session-only confirmation flow. Current UI reference illustrations below are not screenshots. Regenerate actual browser captures using `demo/readme-shots.js` and `demo/import-shots.js`.

| Android-style player (historical) | iPhone user agent (historical) | Timing panel (historical) |
|---|---|---|
| ![Android player](docs/images/player-android-webaudio.png) | ![iPhone user-agent player](docs/images/player-iphone-element.png) | ![Timing panel](docs/images/player-timing-panel.png) |

![Historical simulated status page](docs/images/status-page.png)

| Music import — UI reference | Auto-sync — trial flow reference |
|---|---|
| ![Illustrative importer](docs/images/music-import-reference.svg) | ![Illustrative timing trial](docs/images/autosync-trial-reference.svg) |

### Real-world results

Earlier Android tests included a JBL speaker (~294 ms) and Android Auto (~223 ms); these values are setup-specific. On December 5, 2026, successive acoustic totals were 486.5, 481.2 and 483.2 ms (5.3 ms span). The latter two tests were reported on cellular in a phone wired to a PC setup. The 0.6.29 trial offered 483 ms and the maintainer confirmed audible synchronization. This is not an instrumented end-to-end error measurement or proof of wireless Android Auto/CarPlay compatibility.

Step 1 stays saved for its audio configuration. Step 2 is **session-only**: repeat after refreshing, stopping/restarting listening or reconnecting audio. A confirmed Web Audio total is held independently of changing browser claims; the standard player's manual offset has separate behavior.

## How it works
- An FPP C++ plugin registers as a **MultiSyncPlugin**, the same pattern as fpp-LoRa. It gets every media and sequence
  sync callback inside fppd, on a player (`Send*`) or a remote (`Received*`).
- It turns them into a timeline anchor ("song X was at 12.345 s at server time T") and pushes it over a **WebSocket**
  served by the plugin's own small web server (default port **8099**). The same server provides the **web player** and
  your existing **music files** (`<media>/music`, with HTTP Range).
- The phone estimates the clock offset with NTP-style pings, seeks to the current position, then keeps locked with
  gentle **playbackRate** nudges (hard seek if more than about 120 ms off). An **Adjust timing** control handles Bluetooth or the car.
- Visitors scan a **QR code** (printable sign at `http://<fpp>:8099/qr.html`).

## Install the Home Assistant app from this repository
Install the FPP plugin first (instructions below). To test before the merge, add `https://github.com/bcarriveau/xlisten#playlist-import-preview`; the unqualified URL follows the default branch. Stop the other add-on before starting a second copy (ports conflict).

1. **Settings → Apps → Install app** (older HA: *Add-ons → Add-on Store*) **→ ⋮ → Repositories**.
2. Add `https://github.com/bcarriveau/xlisten` and close the dialog; reload the page.
3. Open **FPP Phone Sync** under *FPP Phone Sync add-ons* → **Install** (it builds on your box) → set the options
   (`ssl: true`, `domain: yourname.duckdns.org`; see `docs/19-https-duckdns-and-guest-dns.md`) → **Start**.
4. **Updates arrive through HA's own Update button** (⋮ → Check for updates to look now), like FPP's Plugin Manager does for
   the plugin. The music stays in `/media/phonesync`. Moving from a local copy in `/addons/phonesync`: see docs/19.
5. Open the app's **Web UI (xListen setup)**, enter the FPP LAN IPv4, Load playlists, select playlists and Import while FPP is idle. Existing manual music is preserved.

## Two ways to run it
| Setup | Who serves phones | When |
|---|---|---|
| **FPP + Home Assistant add-on** (recommended when the show Pi is on Wi-Fi) | `phonesync/` (a Home Assistant add-on repository) on a wired HA box: player, audio, WebSocket, **HTTPS/wss** | The plugin on the show Pi only forwards timing (`ForwardTo`, ~5 KB/s) |
| **Plugin only** | The plugin on the FPP itself (port 8099) | Wired FPP, small crowds, quick start |

Add-on setup, HTTPS (Let's Encrypt/DuckDNS via DNS-01) and name-based guest access are in
[HA guide](phonesync/DOCS.md), [HTTPS guide](docs/19-https-duckdns-and-guest-dns.md) and [cellular guide](docs/21-cellular-access.md). The add-on can also run without the plugin, from
plain FPP MultiSync, but with coarser timing.

## Install (on FPP)
Until it is listed in the Plugin Manager: Content Setup → Plugin Manager → paste
`https://raw.githubusercontent.com/bcarriveau/xlisten/master/pluginInfo.json` into the plugin-URL box → Get Plugin
Info → Install. Updates then come through the Plugin Manager (it needs a git checkout: a folder copied in by hand
cannot update; delete it and install as above, your settings in `config/plugin.xlisten` are kept). Or by hand:
```bash
cd /home/fpp/media/plugins && git clone https://github.com/bcarriveau/xlisten.git && cd xlisten && bash scripts/fpp_install.sh
```
On FPP 9.x, restart fppd afterwards (the plugin ships `callbacks.sh`, which fppd needs in order to `dlopen` the library). Then:
1. On the **player**, enable *Send MultiSync* (Status/Control → MultiSync), or run the plugin on a **remote**.
2. Put matching audio in the music folder: the playlist's media file, or `<sequence-name>.mp3` for sequence-only entries.
3. Open *Status → Phone Sync* for the visitor link, connected-phone count and QR sign.
Settings (*Content Setup → Phone Sync*): `Port`, `GlobalOffsetMs`, `Enabled`, `ForwardTo` (`<HA-IP>:32399` for the
add-on), `ServeLocally` (turn off when the add-on serves the phones), `ForwardProtocol` (leave empty; `1` forces the old
v1 relay format, for comparison).

## Repo layout
| Path | What |
|---|---|
| `src/FPPPhoneSync.cpp` | plugin glue: FPP 9.5/10+ API guards, MultiSyncPlugin overrides |
| `src/SyncCore.*` | callbacks → anchor/epoch, JSON protocol, ping/pong (no deps, unit-testable) |
| `src/MiniServer.*` | dependency-free HTTP/1.1 + WebSocket server (poll thread, Range, keep-alive) |
| `src/Forward.h` | `PSYN` UDP relay format: plugin → standalone server |
| `server/` | `phonesync-server`: standalone server (relay or plain MultiSync in, phones out), used by the HA add-on |
| `repository.yaml`, `phonesync/` | Home Assistant add-on ("app") repository: config, Dockerfile, nginx TLS, `run.sh`, DOCS |
| `www/` | `index.html` player, `welcome.html` portal landing/hand-off, `sync-engine.js` (sync controller), `qr.html` sign, `qrcode.js` (MIT, K. Arase) |
| `harness/` | `fpp-sim`: runs the real plugin with simulated or real-UDP MultiSync; shims for FPP 10+ and 9.5 API shapes |
| `test/` | headless end-to-end sync test, 300-client stress test |
| `tools/` | fake MultiSync UDP sender, test-audio generator |
| `docs/` | **`07-unifi-guest-setup.md` (guest Wi-Fi on UniFi)**, **`08-ha-addon-https-dns.md`**, **`09-auto-calibration-plan.md`**, **`12-android-chrome-drift.md`**, **`13-android-screen-off.md`**, **`14-ios.md`**, **`15-self-healing.md`**, `images/` (README screenshots), research, version differences, architecture, testing, network/QR/captive portal, next steps |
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
node test/watchdog-test.js                                    # fault injection: latency change, clock step, mis-learned drift, context jump -> recovery without reload
(cd demo && node browser-smoke.js)                              # real headless Chrome: engine choice, keep-alive/stream routes, fallback, suspend recovery
(cd demo && node offset-persist.js)                             # timing control: per-engine storage, reset, closed by default
test/addon-sources-in-sync.sh                                   # HA add-on's vendored sources are current
```

## Music licensing
Making audio available to the public, especially over the internet, may require performance, streaming or other rights. Obtain the applicable permissions. Public audio URLs are not authenticated or DRM-protected.

## License
TODO (Bill to choose; all code here is original apart from `www/qrcode.js`, which is MIT).



## 0.6.14 diagnostic: AudioContext latency hint A/B/C

Use the secure player URL with `?engine=webaudio&latency=interactive&debug=1`, then repeat with `balanced` and `playback`. Each reload creates a new context. Switch Bluetooth off, keep the same volume/position, start the player and run Step 1. Copy Details and the timing log; repeat three times per mode. Run the matching standalone mic-test page with `?latency=interactive`, `balanced`, and `playback` (self-test), without running the player in another tab. Compare base/output latency, capture-loop and graph-loop times, and audible show sync at zero. The hint is requested, not a guaranteed hardware buffer setting. A different round trip alone cannot distinguish output buffering from capture/timestamp bias. Baselines are isolated by hint; vehicle timing is session-only. Use `?latency=default` to return to playback. These are diagnostic options, not normal visitor instructions.
