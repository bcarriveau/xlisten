# 17. FPP position jitter and phone rate hunting (0.5.1)

> **0.6.29 context:** Historical controller results remain useful; they are simulations or server timeline measurements, not proof of physical speaker sync or cellular jitter performance. Current field status: [doc 22](22-release-validation.md).

Bill's 0.5.0 run on real hardware (proto 2, FPP clock synced, rtt 1.29 ms) showed two things:

* the timeline residual by FPP clock was **13.56 ms rms / 22.21 ms p95**, with one 9.9 s gap in the callbacks;
* an Android phone on Web Audio swung its playback rate by about ±0.5 % around 1.0 while the audible error stayed small.

Everything here separates **documented** (read in the FPP source or measured on a real fppd) from **inferred**
(a model that reproduces the symptom; not proven on Bill's phone).

## 1. Where the 13.5 ms comes from (documented + measured)

FPP 9.5.3 `SDLOut::ProcessData` (docker/src, the SDL audio output) reports the media position as

    pos = (bytes written so far + extra data - SDL_GetQueuedAudioSize() - DEFAULT_NUM_SAMPLES * channels) / rate / (channels * bytes per sample)

`SDL_GetQueuedAudioSize()` only changes when SDL pulls a buffer, and `DEFAULT_NUM_SAMPLES` is 2048 frames. At 44.1 kHz
that is **46.44 ms**. So the position FPP reports is a *staircase* with a 46.44 ms step: the true position minus an error
that is uniformly spread over +-23 ms. A uniform error of width 46.44 ms has an rms of 46.44 / sqrt(12) = **13.4 ms**,
which is what Bill measured (13.56). We also measured the staircase directly on a real FPP 9.5 fppd in Docker:
successive reports step by 46.44 ms.

This is not network jitter and not our relay: the FPP clock sync (0.5.0) already removed Wi-Fi delay from the picture.
The staircase is in the numbers fppd itself puts in the packet. The `rms 13.5 ms` on the status page is therefore FPP's
own resolution, and it will not go away by changing the plugin.

`MultiSync::SendMediaSyncPacket` is only called when the media output reports `mediaSeconds > 0` and the media is
playing. A 9.9 s gap with no callbacks therefore means FPP had no playing media for that time (a song change, a pause or
a stop), **inferred**, not a lost-packet or Wi-Fi problem (the relay counters showed no loss).

## 2. What 0.5.1 does about it on the server (documented math, simulated numbers)

The staircase has no slope error: over time the *line* through the steps is the true position. So the server fits a long
line instead of anchoring on each report:

* `Timeline` keeps a window of (FPP send time, reported position) pairs, default **30 s** (`--timeline-window-ms`),
  and fits a robust least-squares line (slope limited to 0.98-1.02, restart after a 150 ms jump).
* A step detector watches the last 2 s: if the recent residuals are all biased by more than 8 ms for 1.5 s, the window is
  trimmed to the last 1.5 s and refit. Without it, a real +25 ms change (a seek that moved the show) would be dragged
  across 30 s.
* The status page now shows both: the frame-to-frame jump of FPP's own reports (deviation of consecutive position
  differences from elapsed time) and the same jump for the position sent to phones.

Simulated (a model of fppd's staircase, `test/rate-hunting-test.js`, `test/relay-jitter-test.js`; not Bill's network):
server position error against truth p50/p95 **1.1 / 2.9 ms with a 3 s fit -> 0.4 / 1.2 ms with the 30 s fit**. In the
quantised-FPP relay run (46.44 ms staircase, no network jitter, 90 s): residual by FPP clock rms **13.52 ms** (Bill's
real run: 13.56), frame-to-frame jump of the raw reports rms 23.05 / p95 27.9 ms, **sent to phones rms 0.04 / p95 0.1 ms**;
server error vs truth p50/p95 0.3 / 1.0 ms (30 s) against 1.1 / 3.6 ms for a 3 s window.

## 3. Rate hunting on the phone (inferred cause, reproduced in simulation)

0.5.0 decided once a second on the median of the last 5 errors and aimed to remove the whole error in 1.5 s with a
1 ms exit deadband. Fed a target with ~14 ms rms jitter (the raw FPP staircase), that is a high-gain loop on a noisy
signal; the playback rate follows the noise (about +-0.5 % in the simulation, as Bill saw). The audible error stays small
because the loop is fast, which is why it was not noticed by ear, but it is wasteful and it can be heard as warble on
some material.

0.5.1 changes the controller (`www/sync-engine.js`):

| Part | 0.5.0 | 0.5.1 |
|---|---|---|
| Error filter | median of 5 | median of 5, then an EMA that fades out when the error is large or moving fast |
| Gain | one horizon, 1.5 s | small errors (<6 ms) removed over 12 s; >=12 ms over 3 s; linear in between |
| Deadband | enter 4 ms / exit 1 ms | enter 4 ms / exit **1.5 ms** (on the *filtered* error) |
| Slew | up to 2 %/decision at any error | up to 2 % for large errors, **0.3 %/decision** while the error is under 6 ms |
| Drift integrator | gain 0.02 | **0.006** (the slower loop rang with a ~50 s period at 0.02) |
| Real errors | | unchanged: >20 ms is a seek, >12 ms is fast |

The iOS profile (rare, small rate changes) is effectively unchanged.

Simulated (`test/rate-hunting-test.js`, a fake Web Audio engine with 14 ms rms target jitter, outputTimestamp jitter
and a learned drift; labelled simulated, 10 min runs):

| Case | rate std | max deviation | audible rms / p95 |
|---|---|---|---|
| 0.5.0 (3 s fit, old controller) | 774 ppm | 3526 ppm | 1.4 / 2.7 ms |
| 0.5.1 controller only (3 s fit) | 192 ppm | 422 ppm | 2.2 / 3.8 ms |
| **0.5.1 server filter + controller** | **233 ppm** | **464 ppm** | **2.7 / 4.6 ms** |
| 30 s fit + new controller, outputTimestamp +-10 ms | 219 ppm | 657 ppm | 2.5 / 3.6 ms |
| 0.5.0 with outputTimestamp +-10 ms | 2002 ppm | 4220 ppm | 3.0 / 5.6 ms |
| real +25 ms step at 120 s | back under 8 ms in 4.7 s (0.5.0: 4.6 s) | | |

Honest trade-off: the rate stays inside about +-0.05 % (that is the 0.03-0.05 % goal) but the audible error rises a
little (rms 1.4 -> 2.7 ms), because the filtered error, the slower small-error loop and the wider exit band leave more of the residual alone. It
is still well below what people can hear in a show (tens of ms). The **raw 14 ms** worst case (a server that does not
filter) is *not* fixed by the controller alone: rate std 2495 ppm. The server filter is what prevents that case.

## 4. What to look at on status.html

* "FPP relay": `residual by FPP clock` stays ~13.5 ms rms (that is FPP's own staircase, expected); the new
  "position jitter" line shows the raw jump (about 23 ms rms) against what is sent to phones (well under 1 ms rms).
* Per phone "rate history" (`rh`): values staying within about +-0.0005 of the learned drift (so roughly 0.9998..1.0003);
  `rate changes` should climb much more slowly than in 0.5.0; `err` within about +-5 ms.
