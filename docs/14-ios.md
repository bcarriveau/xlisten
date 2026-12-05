# 14. iPhone / iPad: conservative defaults and real-device test plan

**0.6.29 status:** Real iPhone testing is pending. Start with Safari and the default standard player. Test phone speaker/manual timing, Bluetooth, wired CarPlay, wireless CarPlay with cellular, screen lock and song changes. Auto-sync needs trusted HTTPS; capture-timestamp support is capability-dependent and the standard player may advise. Record model, iOS version, route, network, logs and audible synchronization. The notes below are historical 0.4.1 evidence, not a guarantee on current iOS.

**Status: no iOS device has been available.** Everything here is the most defensible reading of
documented WebKit / Apple behaviour plus a model; the status page flags iOS phones so a drifting
iPhone is visible during the show. The historical tests assumed WebKit-based iOS browsers; use Safari for initial testing.

## Decisions
| Question | Decision | Why |
|---|---|---|
| Player | **`<audio>` element**, never Web Audio by default (auto-detect only picks Web Audio on Android Chrome; `?engine=webaudio` still works on iOS for experiments) | Media elements keep playing with the screen locked. Web Audio on iOS is interrupted when the page goes to the background: WebKit bugs 261554 / 276016 (AudioContext "interrupted"/silent after losing focus; only fixed for contexts whose audio session is `playback`, and still needs `resume()` on `visibilitychange`). We cannot test either path, so use the one with the longest track record. |
| Mute switch | `navigator.audioSession.type = "playback"` at page load and again inside the tap (feature-detected) | Safari 16.4+ API. Default type is `ambient`: media element audio plays through the ringer switch but Web Audio is muted by it (WebKit bug 237322; fix noted by WebKit staff: set the type to `playback`). Harmless where the API is missing (Chrome, older iOS). |
| Pitch | `preservesPitch = false` and `webkitPreservesPitch = false` (as on Android) | WebKit source (`MediaSessionManagerCocoa::audioTimePitchAlgorithmForMediaPlayerPitchCorrectionAlgorithm`): `!preservesPitch` -> `AVAudioTimePitchAlgorithmVarispeed` (plain resampling, linear). `preservesPitch` and rate != 1 -> `Spectral` (time-pitch processing: algorithmic delay, non-linear). |
| Rate nudging | **Rare and large only** (iOS profile in `sync-engine.js`: nudge only above 30 ms error, at most one rate change per 15 s, no steady-state drift learning, hard seek 150 ms) and **self-disabling** | WebKit bug 163433: changing `playbackRate` while playing produces an audible stall of ~80-300 ms on iOS (AVFoundation); comments report it still present on iOS 17.x. Unknown on current iOS. The engine therefore measures: if the audio clock (`currentTime`, not the show timeline, which can legitimately jump when the link reconnects) advances more than 45 ms less than the rates predict (two samples in a row) within 2.5 s of one of its rate changes, it marks the device `rateUnsafe`, sets the rate to 1.0 and from then on corrects with seeks only (seek above 40 ms). Shown on the status page. Real phone clocks differ from the show by tens of ppm (a few ms per minute), so a seek or nudge is needed only every several minutes. |
| `currentTime` granularity | Nothing special; the median filter over 5 samples already handles coarse clocks (tested with 20 ms steps + 4 ms noise) | |
| Output latency (AirPods, CarPlay, speaker) | Not compensated automatically on the element path (an element offers no output-latency API). `AudioContext.outputLatency` exists from Safari 18.4 (MDN BCD; WebKit `AudioContext::outputLatency()` returns 0 when nothing is playing) but is only usable with Web Audio. Visitors/Bill use the per-phone offset slider; round 4 (docs/11) plans slider presets and calibration. | Bluetooth/AirPlay/CarPlay add 100-300 ms of delay no browser reports for elements. |
| Locked screen | Disconnect grace raised to 30 s (a locked iPhone may lose the WebSocket; the element free-runs on the last position, drift of a few ms per minute), Media Session metadata + play/pause handlers, resync on `visibilitychange`/`pageshow`. | Inferred. iOS may freeze page JavaScript while locked; if it does, the audio still plays (element) and the page resyncs with one seek on unlock. Unverified. |
| Screen Wake Lock | Used only where available (secure contexts); not relied on | |

## What WAS tested (and what it does and does not prove)
- `test/controller-sim-test.js` (I0-I2): a model where every playbackRate change stalls audio for 100-250 ms.
  With Android tuning the engine would chase its own hiccups; with the detection it stops after the first
  rate change and holds ~35 ms with seeks only. The model is an assumption (bug 163433), not a measurement.
- `demo/rate-linearity.js`: plays a track, steps `playbackRate` through 1.0 / 1.0005 / 1.003 / 1.01 / 0.99
  with `preservesPitch` false/true and reports media-time advanced per wall-second, in headless Chromium and in
  Playwright's WebKit (WebKitGTK/GStreamer on Linux). **WebKit on Linux is not iOS**: same WebCore/HTML code,
  different media backend (GStreamer instead of AVFoundation), so it shows the web-facing behaviour of the
  engine code (the page works, rates apply, `currentTime` is readable) but says nothing about AVFoundation's
  rate-change stalls. Results: see below.
- `demo/browser-smoke.js`: an iPhone user agent in Chromium selects the element engine.

## Results
Measured here with `demo/rate-linearity.js` (Playwright 1.65 Chromium 156 and WebKit 27.2 on Linux; each setting played 6 s,
the media-clock rate measured against wall time) and `demo/webkit-series.js`. Raw numbers are what the scripts printed; nothing is tuned to them.

| `playbackRate` set | Chromium (preservesPitch=false) | WebKit (preservesPitch=false) | WebKit (preservesPitch=true) |
|---|---|---|---|
| 1.0000 | 0.99935 | 0.99993 | 1.00005 |
| 1.0005 | 0.99988 | 1.00064 | 1.00051 |
| 1.0030 | 1.00237 | 1.00316 | 1.00304 |
| 1.0100 | 1.00960 | 1.01013 | 1.01008 |
| 0.9900 | 0.99132 | 0.99000 | 0.99005 |

- Small rate changes are honoured linearly in both engines at 0.05 % to 1 %. Chromium has about 0.07 % of measurement noise
  here (it reads 0.99935 at a set rate of 1.0), WebKit about 0.01 %. With `preservesPitch=true` Chromium is visibly less
  linear (1.0030 gave 1.00462), which is why 0.4.0 turned it off.
- `currentTime` granularity: Chromium gives a new value about every 1.9 ms, WebKit-on-Linux about every 15.5 ms. If iOS
  Safari is coarse too, a single sample is only good to about +/-8 ms; the engine's median-of-5 error filter and the
  30 ms iOS deadband absorb that.
- Phone page in WebKit (`demo/browser-smoke.js --browser webkit`): the desktop, Android-Firefox and iPhone-UA cases all
  chose the element engine and played the show audio (sync error 38 ms, -9 ms, 40 ms after 14 s, i.e. still settling). In
  `demo/webkit-series.js` (90 s per run) the median |error| was 2.0 ms (desktop UA) and 6.0 ms (iPhone UA). The 95th
  percentile was several hundred ms in both because the sim's short test tracks change song every ~30 s and WebKit
  needed a few seconds and seeks to re-lock after each; between song changes it held 4 to 40 ms. Treat those tails as
  a test-rig artifact until someone watches a real long track.

**What this does not show.** Playwright's WebKit on Linux plays through GStreamer, not iOS's AVFoundation. It cannot show
the iOS `playbackRate` stall (WebKit bug 163433), ringer-switch behaviour, screen-lock behaviour or `audioSession`.
The runtime hiccup detection (falls back to seek-only holding about 35 ms) exists for exactly that gap. All iOS behaviour
remains untested on a real iPhone.

## What to look for on the first real iPhone
`/status.html` shows an orange "iPhone/iPad" badge on the phone's card (red if it is on Web Audio or fell back
to seek-only), `audio session: playback`, rate changes / stalled-by-rate-change, and a summary line
"iPhones connected: N, worst sync error X ms" (warning above 30 ms). If a card says "seek-only", that iPhone
stalls on rate changes (confirming bug 163433 on that iOS version). If sound is silent with the ringer off,
`audio session` will say `auto` or be missing (iOS < 16.4).
