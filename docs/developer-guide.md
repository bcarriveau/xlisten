# Developer and troubleshooting guide

Historical field results and diagnostics: [release validation](22-release-validation.md), [calibration research](20-chirp-calibration.md), [Safari experiments](24-safari-quick-autosync.md).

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
