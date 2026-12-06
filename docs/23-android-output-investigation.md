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

## December 6 handoff: Android Chrome initialization
- Stable master 0.6.42 (8e9b88d); all future experiments on android-context-recovery, already installed in Home Assistant. Do not ask Bill to switch branches.
- S24 Ultra, Chrome 158, FM comparison, zero manual/global offset, WebAudio interactive/keepalive. Correct phone speaker report ~23–25 ms, BT ~265–300 ms, bad state outputLatency 8 ms and paired timestamp near zero/negative, internal error can still be near zero. Physical disconnect/reconnect restores accurate readings, filter follows in 13–16 s.
- 0.6.43 parallel context probe rejected candidate; stream path failed both outputs. 0.6.44 close/reopen in tap with 1 s warm-up succeeded once (270 ms at warm-up) but failed twice later (8 ms). Bill reports page refresh recovers BT startup, Stop/Listen does not.
- 0.6.45 additionally creates a new HTML audio element each Listen, clears MediaSession metadata/state, retains the fresh context close and warm-up. Test repeatedly with BT connected and no refresh/disconnect; capture full log and audible result. A page refresh resets more than JS objects, so this may not fix it. If it fails, investigate actual document reload/user activation and Android audio backend diagnostics before modifying compensation. No fixed offsets; preserve Apple/Firefox behavior; route filter speed separate from initialization.

## 0.6.45 physical test — December 6, 12:55 PM

- All page/module/server identifiers 0.6.45. S24 Ultra Chrome 158, interactive/keepalive, 48 kHz, automatic mode, lock off, zero user/global offset. Fresh AudioContext and HTML audio element creation confirmed by log at 2.9, 67.5 and 95.1 s; every attempt reports outputLatency 8 ms at unlock and after 1 s warm-up. MediaSession audio-session diagnostic reports unsupported (navigator.audioSession); this does not establish whether navigator.mediaSession is supported.
- User reports self-repair only works after a physical Bluetooth disconnect/reconnect. Log shows context interruption at 16.9 s, output 23–24 ms; output rose to 301 ms at 28.9 s, automatic compensation followed to 291 ms at 42.9 s (about 14 s after first logged high reading). At 64.9 s output 303 ms / applied 290 ms. Stop at 66.1 s, Listen at 67.5 s immediately returned to 8 ms; another Stop/Listen at 92.7/95.1 s also returned 8 ms. Remained at 8 ms through 111.1 s, applied 3 ms. Internal p95 3.74 ms is not acoustic verification. Exact physical switch times and audible error magnitude not independently captured in this log.
- Result: 0.6.45 full playback-chain recreation fails reproducibly; it also loses a previously correct report across Stop/Listen. Do not merge. Code inspection confirms Stop closes the context and subsequent Listen creates a new one; this is correlated with regression, not proof of the underlying cause.
- Next isolated A/B test, without another build: existing `fresh=0` URL query disables the Android fresh-chain experiment (preserves the context object but normal shutdown suspends it and stops keepalives). Establish a correct Bluetooth report by page reload or physical reconnection, then Stop/Listen repeatedly without changing the physical route. Capture outputLatency, timestamp, applied claim and audible FM comparison; also test a bad-state restart. If suspension still loses the good report, test document reload versus an explicitly controlled continuous-output lifecycle separately. No offset/filter changes and no Apple/Firefox changes.

## 0.6.45 fresh=0 A/B result — December 6, 1:00 PM

- Existing-context bypass active (no fresh-chain events; suspended -> running on restart). Initially 8 ms; after reported physical route cycle, 301 ms at 23.9 s and applied 290 ms at 39.9 s. Stop 44.0 s; Listen 45.8 s (suspended context still reports 302 ms); resumed 47.8 s with outputLatency 8 ms. The filter held 290 ms temporarily, then accepted persistent low readings at 60.8 s (applied -7 ms). Subsequent restart also reports 8 ms. Later physical route cycle is consistent with 23 ms at 119.6 s, 299 ms at 135.6 s, applied 286 ms at 151.6 s. Exact physical action times and acoustic error not logged.
- Result: preserving the AudioContext object while suspending it and stopping keepalives does not preserve correct browser reporting. Cannot isolate suspension from keepalive teardown with this test. Do not permanently hold a prior Bluetooth claim; legitimate output changes must remain possible.
- Production requirement (Bill): real-world visitor flow, normal QR/browser URL, ordinary Listen/Stop, already paired car audio, no special URLs, flags, forced Bluetooth reconnects or indefinite audio output after Stop as a required workaround. Investigate normal cold startup and document reload before proposing a production change. Continuous-output test would be diagnostic only, not a production solution; no playback code change yet. Related Chromium report: https://issues.chromium.org/issues/388871416 (similar outputLatency behavior; not proof of this device's cause). Preserve Firefox/Apple and stable master, no guessed offsets.
