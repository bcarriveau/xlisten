# Demo: real FPP 9.5.3 fppd in Docker

> **0.6.29 context:** Historical Docker/headless demonstration. The current preview's real-device evidence and outstanding tests are in [release validation](../docs/22-release-validation.md). For current UI capture generation, see [screenshot provenance](../docs/images/README.md). Existing demo screenshots and measured data are not from the current preview.

This is a real `fppd` 9.5.3 (not the `harness/fpp-sim` stand-in) running the installable plugin, playing a generated
click-track playlist with Send MultiSync on, with headless Chrome "phones" locked to it.

## One-command repro

Needs Docker, git, Node.js, ffmpeg, Python 3, and Chrome/Chromium. matplotlib is used for the chart (`pip install matplotlib`).

```bash
# from the repo root (or any cwd)
demo/run-demo.sh
```

That will:

1. Build the `fpp95-demo` image if needed (FPP 9.5.3, Debian 12, distro VLC instead of compiling VLC from source).
2. Start a container with ports **8080** (FPP UI), **8099** (plugin player/WebSocket), **32322** (fppd HTTP).
3. Copy this plugin in, run `scripts/fpp_install.sh` (builds `libfpp-phone-sync.so` against `/opt/fpp/src`).
4. Load click-track mp3s + matching `.fseq` files + playlist `phonesync-demo`, enable `MultiSyncEnabled`.
5. Restart fppd with `SDL_AUDIODRIVER=dummy` (this box has no ALSA device; a real Pi should **not** set this).
6. Run `measure.js` for 130 s: 4 Chrome players (mid-song joins, a 4 s "Wi-Fi" dropout, a forced next-item, stop/start,
   then 150 extra WebSocket clients all downloading the song at once).
7. Write `results/summary.json`, `results/timeseries.csv`, `sync-error.png`, and the screenshots below.

Optional: `DEMO_SECONDS=60 demo/run-demo.sh`. If `dockerd` is not running, start it first (`sudo dockerd`). The first
image build takes several minutes; later runs reuse it.

FPP UI: <http://127.0.0.1:8080/>  
Player: <http://127.0.0.1:8099/>

## Results (this box, 1 Dec 2026, America/Chicago)

Truth is fppd's own MultiSync media-sync callbacks (~99/s), de-staircased with a short local line fit. Phone error is
`audio.currentTime` minus that position (the engine's clock offset and the user/global delay sliders are taken out).
"Steady" samples are those at least 12 s after a join, track change, stop/start, or dropout.

| Phone | Steady samples | Median | p95 | p99 | Mean signed | Engine median | Hard seeks |
|---|---:|---:|---:|---:|---:|---:|---:|
| phone1 (from the start) | 1019 | **4.8 ms** | 17.1 ms | 30.1 ms | −2.0 ms | 1.6 ms | 7 |
| phone2 (start + 4 s dropout) | 1020 | **5.0 ms** | 16.0 ms | 30.8 ms | −3.1 ms | 1.6 ms | 8 |
| phone3 (joined mid-song, t=22 s) | 862 | **5.5 ms** | 14.9 ms | 18.6 ms | −3.9 ms | 1.8 ms | 5 |
| phone4 (joined mid-song, t=30 s) | 861 | **5.4 ms** | 24.8 ms | 34.6 ms | −4.3 ms | 1.7 ms | 5 |

- After a mid-song join or a track change, phones were usually back **within 50 ms in under 1 s**, and **within 20 ms
  in about 0.5–6 s**. After the 4 s dropout, phone2 was within 50 ms in ~2 s.
- The plugin's own timeline vs fppd (the "engine" error) is about **1.6–1.8 ms** median. Most of the remaining 5 ms is
  Chrome's `<audio>` clock, not the plugin.
- **150 extra WebSocket clients** all opened, none dropped, all 150 mp3 downloads succeeded (96 MB). During that load,
  the four Chrome phones stayed at median **5.9 ms** / p95 **22.5 ms**; fppd media-callback gaps stayed at p50 **10.1 ms**
  (p99 10.4 ms, max 56.5 ms). Container CPU was about **3% mean, 12% max**. Ping RTT to the plugin jumped (p50 0.5 ms,
  p95 ~200 ms) while the 150 downloads shared MiniServer's single poll thread, then recovered.

Raw data: `results/summary.json`, `results/timeseries.csv`. Chart: `sync-error.png`.

## Callback rates observed on FPP 9.5.3

During continuous playback of a media+sequence ("both") playlist item, with Send MultiSync on:

- **Media** `SendMediaSyncPacket` callbacks: **~99/s**. Gap p50 **10.09 ms**, p95 10.26 ms, min 10.07, max 10.51 ms
  over a clean 3 s window. (The ~10 ms cadence is fppd's media-output period.)
- The **reported position is stair-stepped every ~46.4 ms** (one 2048-sample period at 44.1 kHz). The plugin smooths
  those steps before sending them to phones.
- **Sequence** callbacks are also produced by fppd, but the plugin **prefers the media clock** when a media callback
  arrived in the last 1.5 s (`mediaPreferenceMs`), which is the right source for audio. `cbStats.seq` stays at 0 in
  that situation on purpose.

Gaps of several seconds appear only when the playlist is stopped (the 8 s gap in the demo is the scheduled stop).

## Screenshots

| File | What |
|---|---|
| `screenshot-player.png` | Visitor player in headless Chrome, locked to `demo-a` |
| `screenshot-plugin-status.png` | Plugin status page (FPP `status.php`, no chrome) |
| `screenshot-plugin-status-in-fpp-ui.png` | Same page inside the FPP 9.5.3 UI (Status/Control → Phone Sync) |
| `sync-error.png` | Four-phone error vs fppd over the 130 s scenario |

## Docker notes

- FPP's own Dockerfile is "developers only" and, on x86, compiles VLC from source. `docker/Dockerfile.fpp95` uses
  Debian's `vlc`/`libvlc-dev` instead, which is what a Pi image does.
- There is no sound card in this container, so fppd's SDL output must use the dummy driver or media will not start
  (`Could not open audio device`). That is a Docker limitation, not a plugin one.
- `fppd` will not `dlopen` a C++ plugin unless the plugin directory has a `callbacks.sh --list` that prints `c++`.
  Missing that file was a real bug found in this demo; the plugin now ships it.

## What this demo cannot cover

A real Pi 4 running a show, UniFi guest isolation on a Dream Machine Pro, and physical iPhone/Android behavior
(captive-portal sheet, screen lock, track changes while locked, Bluetooth delay). Those still need Bill's hardware;
the UniFi steps and phone test plan are in `docs/07-unifi-guest-setup.md`.

## v0.3: phones on the Home Assistant add-on (HTTPS/wss), timing relayed from real fppd 9.5.3
Same scenario and same truth (fppd's raw callbacks, via the plugin). This time the 4 phones open the **add-on
container** at `https://127.0.0.1:18443/`: nginx TLS in front of `phonesync-server`, with a self-signed test cert.
The plugin in the fppd container forwards timing with `ForwardTo = 172.17.0.1:32399`. The 150-client load hits
the add-on's HTTP port. Results are in `demo/results-ha/`. Run it with:
```
node demo/measure.js --plugin http://127.0.0.1:8099 --phones https://127.0.0.1:18443 --load-url http://127.0.0.1:18099 --out demo/results-ha --shots demo/results-ha
```
| Steady error | phone1 | phone2 | phone3 | phone4 |
|---|---|---|---|---|
| Add-on, https/wss: median / p95 / p99 (ms) | 4.1 / 11.4 / 13.8 | 6.5 / 16.0 / 19.1 | 4.5 / 12.2 / 15.6 | 4.1 / 13.7 / 25.0 |
| Plugin direct, rerun the same day: median / p95 / p99 (ms) | 4.6 / 17.7 / 25.2 | 4.3 / 14.1 / 24.2 | 5.5 / 13.6 / 17.0 | 4.6 / 15.5 / 26.7 |

Other results:
- **Under load** (150 WebSocket clients plus 96 MB of downloads from the add-on): phones stayed at median 4.1 ms,
  p95 11.6 ms. There were 0 drops, and pong p99 was 119 ms.
- **Convergence after a join or track change:** within 50 ms in ≤ 3.0 s, versus ≤ 1.5 s plugin-direct. The difference
  is one cold-start join on phone1, which needed 2 corrective seeks.
- **Measurement fix:** `measure.js` now treats samples up to 300 ms *before* a detected fppd segment start as
  disturbed. The track change is reported a few ms after it happens, and those few samples carried a bogus
  multi-second "error".
