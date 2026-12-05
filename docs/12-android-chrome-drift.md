# 12. Android Chrome audible drift (0.4.0)

> **0.6.29 context:** Historical drift investigation. Current Web Audio calibration holds a session-only confirmed total; Chrome's reported claim can change independently of audible timing. See [doc 20](20-chirp-calibration.md).

## Symptom (Bill, Dec 2 2026)
Android phone, Chrome, built-in speaker, screen on: "I can get it close, then it's
out again a bit later". Laptop on the same Wi-Fi stays close. Meanwhile
`status.json` showed both phones within 3-8 ms and the learned rate around
1.001 (`1.00099`, `1.00127`). So the engine believed it was in sync while what
came out of the speaker wandered. Bluetooth and screen-off throttling are ruled out.

## What is documented (Chromium source)
`media/filters/audio_renderer_algorithm.cc` (`ChooseBufferMode`, main branch):

- `preservesPitch = false` -> **always the resampler**. The source comment says this is
  to avoid pops "when making minute adjustment to the playback rate, to fix timestamp
  drift between multiple clips" - exactly our use case. The clock gets the exact rate.
- `preservesPitch = true` (what we set before):
  - if `ceil(window*rate)` and `ceil(window/rate)` both round back to the 20 ms OLA window
    (960 frames at 48 kHz), the rate is treated as **passthrough at exactly 1.0**: any
    rate within about **±0.104 %** of 1 is silently ignored;
  - otherwise **WSOLA** time-stretching. The renderer comments say WSOLA consumes input
    non-linearly ("effective rates between 1 and 3 and a/v sync drift of +/- 20ms" at 2x).
  - Switching between passthrough and WSOLA discards WSOLA's state (`SetFillBufferMode`).
- Chromium commit 8be8f34 (Jul 2024, crbug 40190553): before it, repeated rate changes
  with WSOLA made "delay build infinitely"; after it the clock follows WSOLA's
  effective rate. Phones on an older Chrome / WebView would still have that bug.

## What is inferred (not measured on Bill's phone yet)
Our controller changed the rate about once a second by small amounts around 1.001 -
right on the ±0.104 % passthrough edge. So the phone kept flipping between "ignore the
nudge" and "WSOLA-stretch it", and the audible output and `currentTime` disagree by
WSOLA's non-linearity and the state resets at every flip. The engine's error (computed
from `currentTime`) stayed small; the sound did not. The learned ~0.1 % drift is itself
suspicious (real crystals differ by <0.05 %) and fits the passthrough deadband: a nudge
below 0.104 % does nothing, so the integrator winds up until it crosses the edge.
The laptop most likely held because its corrections stayed inside passthrough (or it is
not Chrome); we have not checked which browser it is.

`test/controller-sim-test.js` contains a *model* of this (deadband, WSOLA sawtooth,
unseen jump per mode switch). With the old settings the model's audible error grows to
100+ ms while the engine reports <5 ms. That shows the mechanism, not real numbers.

## Fix
1. `www/index.html`: `preservesPitch = false` (plus webkit/moz prefixes). Rate nudges
   are now plain resampling: linear, exact, reported correctly. Pitch shift is
   frequency x rate: 0.1 % = 1.7 cents (inaudible); the new 0.8 % cap = 14 cents, only
   while correcting an error > 4 ms. iOS Safari with `preservesPitch=false` uses
   AVFoundation's varispeed, also linear.
2. `www/sync-engine.js` controller: normal cap 0.8 % (was 2 %), 3 % after a seek
   (was 5 %), slew limit 1 % per decision, deadband 4 ms in / 1 ms out, drift integrator
   runs inside the deadband too (gain 0.02) so a constant drift doesn't park the error at
   the band edge. Hard seek still at 120 ms.
3. Optional Web Audio player (`www/webaudio-player.js`, `/?engine=webaudio`, remembered
   per phone): decodes the track into an AudioBuffer, schedules it at known graph times,
   and reports `currentTime` as the position of the sample at the speaker now, using
   `AudioContext.getOutputTimestamp()` (fallback `outputLatency + baseLatency`), median
   filtered. Seeks are exact (no seek lead), crossfaded 6 ms. Cost: ~90 MB RAM per
   4-minute track, current + next track decoded. Not default until tested on real
   phones (memory, and whether Android keeps an AudioContext playing with the screen off).
4. Diagnostics: every phone sends `ua, path, clock, pp, outLatMs, baseLatMs, audLatMs,
   driftPpm, seeks, rh` (last 12 rates). They appear in `status.json` `phones[]` and on
   `/status.html` under each phone.

## How to confirm on the phone
- Reload the player page on the phone (the old page is cached otherwise).
- `/status.html`: under the phone, `player element  preservesPitch false`.
- `rates`: values should sit close together (e.g. 1.0003 1.0003 1.0004) rather than
  jumping around 1.001-1.02. `drift` should settle under a few hundred ppm.
- Ear test: line up with the radio, listen again 2-3 minutes later.
- If it still wanders: tap "try Web Audio" under the graph, re-test, and send the
  status page: `clock outputTimestamp` and `audible lag` (typically 40-150 ms on Android).
