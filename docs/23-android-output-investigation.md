# Android audio-output investigation (0.6.40 baseline)

Physical comparison: same Android phone built-in speaker versus FM radio; user reported Chrome at +120–140 ms when its applied claim was 62 ms, then close at zero when its claim rose to 184–202 ms. Firefox sounded close at zero while its timestamp-derived claim was 0 ms. These observations do not identify actual acoustic latency independently of the show/FM reference. Clearing cache/restarting the browser coincided with the change, but causality is unproven.

Relevant specification: https://www.w3.org/TR/webaudio/ (currentTime advances nonuniformly; its difference from getOutputTimestamp contextTime is not a reliable latency estimate). Chromium Android buffering report: https://issuetracker.google.com/issues/590515860 (different devices; not proof of the cause on this phone).

## Repeatable test matrix

- Android Chrome/Firefox, same phone and FM reference, Bluetooth off and confirmed speaker output. Start at zero, playback latency hint, record version and 60–120 s of steady playing. Note actual preferred offset only after settling. Repeat three fresh sessions per browser and then through song transitions.
- Chrome interactive latency hint: compare separately; restore playback hint afterward. No change to default until physical evidence supports it.
- Repeat after screen lock/return, app switch, and actual Bluetooth connect/disconnect. Keep calibration state and physical route noted separately. Do not infer Bluetooth from delay.
- Optional USB debugging: compare Android audio_flinger/audio policy dumps in low-claim and high-claim sessions; compare actual sample rate, output path and buffer sizes. Logs may contain device identifiers, inspect before sharing.
- Physical iPhone Safari: same song transitions, repeated song, foreground/background, speaker and Bluetooth, Step 1/2 separately. Desktop CI is not physical device validation.

## Acceptance

No fixed offset based on browser, UA, or inferred output type. No changes to 0.6.40 controller gains or automatic compensation pending reproducible measurements. Report API latency, applied claim, internal error and acoustic comparison separately. Step 1 high-delay safety gate remains conservative; a high-latency speaker can still be blocked, so do not claim calibration is fixed.

## 0.6.41 physical interactive-mode results / 0.6.42 decision

Android Chrome playback hint with Bluetooth enabled and phone speaker: claim ~59 ms, audible delay; resetting AudioContext did not recover. Interactive hint: base latency 4 ms rather than 21.3 ms, applied 22–25 ms and audible sync at zero. Refresh and 51 seconds hidden maintained timing. Actual Bluetooth speaker applied 266 ms, audible sync at zero. Live disconnect/reconnect changed compensation 267 -> 27 -> 292 ms, recovered in roughly 15 s each direction, confirmed by ear. Do not confuse internal error with acoustic verification.

0.6.42 changes Android Chrome default only; explicit settings are retained. Test `?latency=default` to select new default or `?latency=playback` to restore old behavior. Faster route recovery remains a separate experiment; preserve rejection of temporary low readings, microphone holds, and verified totals. Other phones, car audio, extended use and physical iPhone are not yet verified.

## Experimental context recovery (0.6.43 branch)
0.6.42 could still report 8 ms output / negative timestamp-derived latency on actual Bluetooth. A 300 ms estimate returned after reconnect, and re-anchor at 104.5 s restored audible synchronization. A separate test branch probes a fresh context on the observed suspicious state and retains the original if the candidate fails. It is not proof of acoustic correctness, and a low-latency phone speaker can also trigger the heuristic. One attempt per listening session; no hard-coded correction or accelerated filter. Disable with `?recover=0`.
