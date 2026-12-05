# fpp-phone-sync

Show audio on visitors' phones, in sync with your lights. **Fully local**: no cloud, no app, no audio upload.
A local alternative to PulseMesh for Falcon Player (FPP) **9.5 and newer**.

## Where we are (v0.6.14)

**Status: prototype.** It compiles against FPP 9.5.3 and current master, passes the simulated end-to-end tests, and has been
run inside a **real FPP 9.5.3 fppd** (Docker on x86), where headless Chrome phones settled within about **5 ms** (median)
of fppd's position (`demo/`). Phones run on **Home Assistant add-on 0.6.14** (the FPP plugin stays 0.5.0).

| Area | State |
|---|---|
| FPP plugin (9.5+), MultiSync timing, `ForwardTo` relay | works in the real-fppd Docker demo; **not yet run on a real Pi or a UniFi guest network** |
| Home Assistant add-on (player, audio, WebSocket, optional HTTPS) | installs and runs on Bill's HA; plain HTTP today (so no Screen Wake Lock) |
| **Android Chrome** | Web Audio engine (measures what is at the speaker, `getOutputTimestamp`) is the default, with a playing keep-alive `<audio>` element + Media Session so it should keep playing with the **screen off**; falls back to the standard player. Drift on the standard player was fixed in 0.4.0 (`preservesPitch=false`). **Screen-off behaviour is built from documented Chrome behaviour and tests, but still needs a real-phone check** (`docs/13-android-screen-off.md`) |
| **iPhone / iPad** | standard `<audio>` player, `audioSession='playback'`, rare rate changes with automatic fallback to seek-only. **No real iPhone has been tried**; choices are documented-behaviour guesses (`docs/14-ios.md`) |
| Visitor controls | one big button; a collapsed **Adjust timing** panel (default 0 ms, tap -50/-5/+5/+50, Reset to 0) saved separately for each engine |
| Diagnostics | `/status.html`: per-phone card with engine, clock source, output latency, rates, stalls/recoveries, an iOS badge, and the **watchdog re-anchor counter with reasons** |
| Pi -> add-on timing (0.5.0) | relay protocol v2: FPP send time + two-way clock sync, so Wi-Fi delay/bursts/holds no longer move the show timeline; out-of-order/duplicate/stale packets dropped. In a **simulated** bad Wi-Fi link the server timeline error went from p95 112-167 ms (over 120 needless re-anchors a minute) to p95 3.5-7 ms (none); see `docs/16-psyn-v2.md`. Not yet measured on Bill's network (status page shows it live) |
| Position jitter / rate (0.5.1) | FPP's own position reports are a 46 ms audio-buffer staircase (~13.4 ms rms, source-documented and measured); the add-on fits a 30 s line so phones get a near-jitter-free target, and the phone rate loop is filtered (simulated: rate std 774 -> 233 ppm). Song change with the screen locked is event-driven (best guess, needs a real-phone check). `docs/17`, `docs/18` |
| **Auto-sync (Beta, one button since 0.6.14)** | one tap under *Auto-sync (Beta)* measures the current speaker or car by the microphone's capture-timestamp loop (the full round trip; no Step 1 required), compares with Chrome's own estimate and either leaves it (already right) or holds the measured delay, with Undo and "Sounds right? Remember this". Optional *Fine-tune this phone* still records a speaker baseline so both answers can be compared. **Needs the https link** (`docs/19`). Tried on Bill's Android 10 / Chrome phone with a JBL speaker and Android Auto (see *Real-world results*; those numbers were from the earlier two-step method); not yet on iPhone or CarPlay. `docs/20` |
| HTTPS (0.6.0) | the add-on serves https from the Duck DNS app's certificate (`domain` option), checks the name/expiry, falls back to http; UniFi guest DNS record in `docs/19`. Tested with a self-signed certificate for a placeholder name; **not yet with a real DuckDNS certificate or UniFi** |
| Self-healing (0.4.2, budget 0.5.0) | a watchdog re-anchors the player (what a page reload used to fix) when it detects stuck/biased error, a clock step, a context clock jump, a latency step or a stuck element, at most 3 audible times per 5 min; see `docs/15-self-healing.md` |

Not done yet: real-phone/Bluetooth/car tests of Auto-sync, a real DuckDNS certificate and UniFi DNS check, the experimental listen-to-radio mode (fails in the real-loop test), presets/QR landing page.

### Screenshots
These are from the **simulated** show (`harness/fpp-sim`, short test tracks, headless Chrome standing in for phones; regenerate with
`demo/readme-shots.js`). The page code is the real code.

| Android Chrome (Web Audio) | iPhone (standard player) | Adjust timing opened |
|---|---|---|
| ![Android player](docs/images/player-android-webaudio.png) | ![iPhone player](docs/images/player-iphone-element.png) | ![Timing panel](docs/images/player-timing-panel.png) |

`/status.html` with four phones: two simulated, one Android Chrome on Web Audio, one iPhone user agent (flagged, standard player).
The small jumps in a phone's graph are seeks when it joined.

![Status page](docs/images/status-page.png)

**Auto-sync.** Under *Auto-sync (Beta)* in the Timing box. Since 0.6.14 the first-visit path is one **Auto-sync this speaker / car** button; *Fine-tune this phone* is optional and collapsed. The pictures below are from the 0.6.12 two-step cards (same simulated show; for the second and third picture the page's own Auto-sync code ran in a simulated room, so the 383 ms is the simulated room's delay, not a real speaker). The result / Undo / "Sounds right? Remember this" screen is unchanged.

| 0.6.12 first visit (two cards; now one button) | 0.6.12 after Step 1 | Result, Undo, "Sounds right? Remember this" |
|---|---|---|
| ![Auto-sync first visit](docs/images/autosync-steps-first-visit.png) | ![Auto-sync step 1 done](docs/images/autosync-step1-done.png) | ![Auto-sync step 2 result](docs/images/autosync-step2-result.png) |

### Real-world results
From Bill's tests on an **Android 10 phone with Chrome** (the only real phone tested so far):

| Output | Two-step total (0.6.11–0.6.13) | Direct capture loop (what 0.6.14 applies) | Chrome's own estimate | |
|---|---|---|---|---|
| Phone speaker | — | **38 ms** | — | The loop is about the speaker delay alone, so the microphone timestamps look close to exact on this phone |
| JBL portable Bluetooth speaker | about **294 ms** (loop 332 − speaker 38, plus the speaker's own claim, about 324 as a full two-step total) | **332 ms** | about 300 ms | Chrome was close; direct and two-step differ by about 8 ms |
| Android Auto (car) | **223 ms**, verified by ear against the lights (loop 457 − a 282 ms baseline + a 48 ms claim) | the absolute loop on that run was **457 ms** | about 150 ms | Chrome was about 70 ms short of the two-step / by-ear number. 0.6.14 will apply the direct loop and log both when a fine-tune baseline exists; watch the lights to see which is right |

- After the 0.6.11 smoothing of Chrome's estimate, sync stayed within about **10 ms** of the lights (on the two-step / by-ear total).
- Not tested yet: any iPhone, and CarPlay. 0.6.14's one-button path has not been tried on a real phone yet.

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
1. **Settings → Apps → Install app** (older HA: *Add-ons → Add-on Store*) **→ ⋮ → Repositories**.
2. Add `https://github.com/bcarriveau/xlisten` and close the dialog; reload the page.
3. Open **FPP Phone Sync** under *FPP Phone Sync add-ons* → **Install** (it builds on your box) → set the options
   (`ssl: true`, `domain: yourname.duckdns.org`; see `docs/19-https-duckdns-and-guest-dns.md`) → **Start**.
4. **Updates arrive through HA's own Update button** (⋮ → Check for updates to look now), like FPP's Plugin Manager does for
   the plugin. The music stays in `/media/phonesync`. Moving from a local copy in `/addons/phonesync`: see docs/19.

## Two ways to run it
| Setup | Who serves phones | When |
|---|---|---|
| **FPP + Home Assistant add-on** (recommended when the show Pi is on Wi-Fi) | `phonesync/` (a Home Assistant add-on repository) on a wired HA box: player, audio, WebSocket, **HTTPS/wss** | The plugin on the show Pi only forwards timing (`ForwardTo`, ~5 KB/s) |
| **Plugin only** | The plugin on the FPP itself (port 8099) | Wired FPP, small crowds, quick start |

Add-on setup, HTTPS (Let's Encrypt/DuckDNS via DNS-01) and name-based guest access are in
`phonesync/DOCS.md` and **`docs/08-ha-addon-https-dns.md`**. The add-on can also run without the plugin, from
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
Playing music to the public on phones is a public performance, like FM. You are responsible for any licences.

## License
TODO (Bill to choose; all code here is original apart from `www/qrcode.js`, which is MIT).
