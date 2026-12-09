# xListen (FPP Phone Sync)

Show audio on visitors' phones, synchronized with Falcon Player (FPP) 9.5 and newer. Scan a QR code and listen in a browser — no visitor app, account, cloud audio service or subscription. Local Wi-Fi is the default; optional cellular access uses the Home Assistant add-on, a trusted HTTPS certificate and a restricted port forward.

## 0.7.13 — Stable release

FPP plugin 0.5.0; Home Assistant add-on/standalone server 0.7.13. Stable promotion authorized by the maintainer; real-show acceptance remains outstanding. **Install the FPP plugin first.** HA is optional. Plugin-only mode serves audio and timing locally over HTTP; microphone calibration needs a separate trusted HTTPS front end in that mode.

| Feature | Status |
|---|---|
| FPP relay / HA player | Used on the maintainer's show network; PSYN v2 carries timing, not audio. |
| HA music import | First full import copied 14 files, including MP3/M4A and names with spaces. Repeat imports and nested/dynamic playlists need further field validation. |
| Android Chrome | Recommended Android browser; Web Audio default, baseline-free Quick Auto-sync confirmed on the maintainer’s setup. Other Android browsers offer Open in Chrome. |
| Auto-sync | Android Chrome Quick Auto-sync (no speaker baseline, ~10–15 seconds); optional two-step precision calibration, reversible trials and manual timing. |
| Cellular | Playback and audible synchronization confirmed in a wired phone-to-PC test. Wireless Android Auto, CarPlay, long-run drift and WAN security acceptance checks remain open. |
| iPhone/iPad | Web Audio by default when available; phone speaker and car/Bluetooth timing modes, manual confirmation, predecoded next-song handoff. Standard Audio fallback supports manual adjustment. Locked-screen CarPlay acceptance pending. |
| HTTPS | Trusted DuckDNS certificate used in field testing. Local-only needs no WAN port forward; optional public listener is separate. |
| Diagnostics | Local status page, timing log, per-phone telemetry, calibration Details and optional WAV export. |

### Start here

- [Installation and music import](phonesync/DOCS.md)
- [HTTPS and guest DNS](docs/19-https-duckdns-and-guest-dns.md)
- [Optional cellular access](docs/21-cellular-access.md)
- [Auto-sync instructions and technical history](docs/20-chirp-calibration.md)
- [Field results and merge checklist](docs/22-release-validation.md)

### Screenshots and interface

The following **UI illustrations** reflect the current visitor workflow; they are not device screenshots or acoustic test evidence. Actual historical simulated captures remain in [docs/images](docs/images/README.md). The screenshot generator now includes the Quick-first interface and Android browser recommendation.

| Android Chrome — Listen | Quick Auto-sync — result | Other Android browsers |
|---|---|---|
| ![Quick Listen dialog](docs/images/quick-listen-reference.svg) | ![Quick result and confirmation](docs/images/quick-result-reference.svg) | ![Open in Chrome dialog](docs/images/chrome-recommendation-reference.svg) |

![Music importer reference](docs/images/music-import-reference.svg)

### Real-world results

Earlier Android tests included a JBL speaker (~294 ms) and Android Auto (~223 ms); these values are setup-specific. On December 5, 2026, successive acoustic totals were 486.5, 481.2 and 483.2 ms (5.3 ms span). The latter two tests were reported on cellular in a phone wired to a PC setup. The 0.6.29 trial offered 483 ms and the maintainer confirmed audible synchronization. This is not an instrumented end-to-end error measurement or proof of wireless Android Auto/CarPlay compatibility.

On December 6, Android Chrome 0.6.64 measured 310.0/310.3 ms with both signals detected (5/5 each) while the browser reported about 9 ms. Quick automatically applied 310 ms before show playback; the maintainer confirmed synchronization by ear when the show began. A 0.6.66 repeat measured 309.0/309.1 ms with a near-correct browser estimate and offered a reversible trial instead. These are repeatable capture estimates, not independently measured absolute acoustic error.

Research tools remain available on the local HTTPS listener for troubleshooting, not on the restricted cellular listener. They are not part of visitor setup or release acceptance.

### Visitor setup

Scan the QR code and choose FM Radio, Phone Speaker or Car Audio / Bluetooth. Park safely before adjusting timing.

- **FM Radio:** tune to the configured station; no phone streaming.
- **Android Phone Speaker:** tap to listen; automatic timing, optional manual adjustment.
- **Android Car Audio / Bluetooth:** connect first, tap to listen in Chrome, and run Quick Auto-sync when prompted. Check the lights and confirm; precision calibration or manual adjustment remain available.
- **iPhone/iPad:** use Safari (other identifiable browsers offer a copy-link recommendation or Continue), choose the output, tap to listen and confirm by ear when music plays. Adjust + if audio is late or − if early. Standard Audio fallback uses manual timing only.
- **Regular Bluetooth:** additional manual adjustment may be needed. Keep the page open; recheck timing after refreshing or changing output.

If enabled by the host, Start the Show is available after tapping Listen (FM does not require streaming). Code protection is enabled by default. See [release acceptance](docs/22-release-validation.md) for real-show validation.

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
Install the FPP plugin first (instructions below). The normal repository URL follows master. Stop a development add-on before starting the stable copy (ports conflict); preserve `/media/phonesync`.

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
