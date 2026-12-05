# 20. Auto-sync: current behavior and development history

## Current behavior — 0.6.29

The historical sections below document past designs, not current instructions. Use trusted HTTPS; park, disconnect the vehicle/speaker, and measure Step 1 using the phone speaker. Reconnect and listen, then run Step 2. Capture-based total = mean of two independent capture loops − saved speaker loop + speaker claim. Do not add network ping or subtract Chrome's current estimate again.

When acoustic measurements agree closely but browser claims conflict, a reversible **Try measured timing** option may appear. Requires strong two-signal readings (≤5 ms spread), valid baseline, steady pre/post probes, corroborating post-mic claim, and no detected device changes. Tap within 60 seconds; wait four seconds and confirm only when audio matches the lights. Undo is available. Weak measurements remain rejected. A reported “call mode” latency drop does not establish a physical Bluetooth profile change.

Step 1 stays saved; Step 2 is session-only. Refresh, stop/restart or reconnect audio requires Step 2 again. No saved vehicle timing restore. Standard element playback may advise rather than apply. Microphone samples are processed locally; WAV export is optional and user initiated.

![Illustrative current trial interface](images/autosync-trial-reference.svg)

### Field evidence — December 5, 2026

| Capture loops | Total | Outcome |
|---|---:|---|
| 483.5 / 487.4 ms | 486.5 ms | Claim comparison rejected |
| 479.4 / 480.8 ms | 481.2 ms | Cellular; no automatic application |
| 484.4 / 479.7 ms | 483.2 ms | Cellular, phone wired to PC; 483 ms trial offered, audible sync confirmed |

Baseline 23.2 ms; speaker claim 24.3 ms. Latest test: no device-change events, 4.6 ms spread. Totals span 5.3 ms, which measures repeatability, not absolute sync error. Wireless Android Auto, iPhone/CarPlay and long-run cellular playback remain unverified. See [release validation](22-release-validation.md).

## Historical design notes (0.6.0 onward)

**Short version.** *Adjust timing -> Auto-sync timing* plays 8 short beeps through the **same output the show uses**
(phone speaker, Bluetooth, car), records them with the microphone, finds them and sets the timing offset. It needs the
https link (`docs/19`), because browsers only allow the microphone on secure pages.

## How it works
1. The tap starts it (a user gesture, needed for the mic and audio). The show is muted but keeps running, so sync is not lost.
2. A 6.9 s train of 8 log chirps (800 -> 5500 Hz, 120 ms each, irregular gaps) plays through the show's own path: the Web
   Audio graph (Android) or a second `<audio>` element (iPhone/desktop).
3. The page records the microphone (AudioWorklet, ScriptProcessor fallback), every block stamped with the audio clock.
4. The recording is cross-correlated with the known train (band-limited, whitened, so reflections/rumble matter little).
   It uses the first strong arrival (direct sound), checks that the burst spacing matches, and measures the arrival time.
5. **Offset = arrival - the time the player claims the sound is audible - the microphone's own delay.** The claim comes
   from `getOutputTimestamp` (Web Audio) or the element's `currentTime` line (so the output latency the engine already
   compensates is **not** counted twice: `residual = raw loop - engine claim`, `applied = residual - mic delay`).
   The mic delay is the one thing the chirp cannot see. **0.6.1:** in order of trust it is (a) *measured on this phone* by
   the one-time "Measure this phone's microphone" step (phone speaker, Bluetooth off, where the output claim is accurate, so
   what is left is the microphone path), stored in the phone's `localStorage`; (b) the track's reported latency; (c) a
   typical 25 ms. With (b)/(c) a result bigger than 150 ms is **held back** (nothing changes) because on Android the
   microphone path alone can add 100-300 ms; a result over 250 ms with no Bluetooth/car sign is also refused.
6. **Confidence** (high / ok / low) from signal-to-noise, how many of the 8 beeps were found, how evenly they landed,
   gaps in the recording and clipping. Low -> nothing is changed and it says why. If it is not sure it tries a second time
   and uses the mean (two tries more than 30 ms apart = refuse).
7. Inside +-30 ms it says "already in sync" and keeps 0 (the measurement cannot tell that from a wrong mic-delay guess).
   Result is rounded to 5 ms, applied through the normal offset (stored per engine), with **Undo**.

The microphone is used for about 10 s, nothing is recorded to disk or sent anywhere.

## 0.6.1: the 300 ms bug (Android + Bluetooth speaker)
Reported: Auto-sync always set 300+ ms and the sound was clearly worse than 0. Not reproduced on real hardware (no phone
here). **Proven** (simulation): a microphone path with a fixed extra delay is indistinguishable from a late speaker, and the
0.6.0 code assumed 25 ms; a 300 ms mic path produced exactly "+275 ms applied" (`demo/autosync-browser.js --only mic`).
**Inferred, not proven**: that Chrome on that Android phone really has a ~300 ms input path (Web Audio input is buffered
separately from output, and the engine already compensates the ~160 ms Bluetooth output latency it reports, so a true
Bluetooth surplus of 300 ms would not have sounded worse than 0). The new readout (page: *Details*, `status.html`, `status.json`
`calRawMs / calClaimMs / calResidualMs / calInMs / calAppliedMs`) shows the numbers from a real phone to confirm or refute it.

## 0.6.2: the audit (checked against the code, not taken on faith)
An outside review of 0.6.0 made these claims. Verdict, with how it was checked:
| Claim | Verdict |
|---|---|
| Bluetooth latency counted twice | **Refuted**: `raw = mic arrival - (start + engine claim)`; the claim is subtracted once (the reviewer agreed). |
| Applying replaces the user offset, repeat runs do not accumulate | **Confirmed** (`setOffsetMs(R.offsetMs)`). |
| `baseLatency` added to the mic latency | **Confirmed in code** (only when the track reports `settings.latency`, which Chrome rarely does); removed. Not Bill's 300 ms. |
| A2DP -> HFP switch when the mic opens | **Untestable here** (no phone, no Bluetooth). Plausible and dangerous; detection added (output delay before / mic open / during / after, device-change events, track lost) -> refuse. |
| Overlapping-chunk assembly bug | **Confirmed**: a repro with a 100-sample overlap on the last chunk throws `RangeError: offset is out of bounds`; with overlaps in the middle 1948 samples were displaced. **Not the cause of Bill's ~300 ms**: AudioWorklet chunks are stamped with contiguous render times (no overlap), and the bug shifts audio by the overlap, not by a constant 300 ms. The readout now counts overlaps/gaps. |
| ScriptProcessor `playbackTime` is an output time | **Confirmed** (spec); in a simulated room the fallback read 202 ms where the worklet read about 135 ms for the same delay. Fallback never applies now. |
| Stops after one high reading; one good + one failed accepted | **Confirmed** (`break` on high; `good.length` 1 accepted). Fixed: two agreeing readings. |
| High confidence does not mean accurate | **Confirmed** (signal-only score). Now three separate confidences. |
| Offset applied while the mic is open; cancel not re-checked; timers leak on error; engine can change | **Confirmed**; fixed (and tested: the trace shows mic-closed before offset-applied). |
| Recording gaps only lower confidence | **Confirmed**; now rejected when large. |
| Echoes: a stronger reflection could win | **Partly confirmed**: the 20 ms direct-sound window exists, no check for a competing whole-pattern peak. Added a rival-alignment check. The simulated suite (reflection 3 dB louder, 12 reflections) was already correct. |
| +-30 ms zeroed | **Confirmed by design**; 15 ms once the mic delay is measured. |
| Offset per engine, not per output | **Confirmed**; per-route saved timing added (names the browser exposes + a delay class). Cannot be validated without real Bluetooth. |
| iOS calibration uses a separate `<audio>` element | **Confirmed**, unchanged (documented limit). |
| Desktop loop test proves the change, not the absolute latency | **Confirmed** (the rig measures the *difference* for +7 loopback stages). |
| Real phones, iPhone, cars untested | **Confirmed**: still untested. |

## 0.6.3: real-phone data and the mic-state bug
**Real phone (Android 10 Chrome, Bluetooth speaker, output claim about 191 ms, saved "mic delay" 360 ms from 0.6.1):** Auto-sync gave
-180 ms then -115 ms, both labelled "+-15, high confidence". Bluetooth is never early, so both are wrong, and a 65 ms spread between two
runs of the same setup shows the beeps are not repeatable there. Causes that fit (not separable from one phone): the 360 ms baseline
is mic path + the built-in speaker's own output-latency error (+ voice processing if the phone ignores the constraints), not the
mic alone; Bluetooth start-up latency also differs between runs. What changed:
- On an output the phone says is delayed 130 ms or more, the beeps are **never applied** (`needShowRelative`); an answer below -30 ms is
  rejected as **tune by ear** (`tuneByEar`). Unit tests: `test/autosync-gating-test.js`.
- **Confidence = actual agreement.** Readings must agree within 25 ms (15 in show-relative mode), "high" needs <= 10 ms; +- is never below
  the spread; the spread and readings are reported. (Before, one run's own score was labelled "high" and the +-15 was a constant.)
- Saved 0.6.1 mic delays are deleted on load (storage key `phonesync.micLat.v2`). The baseline is only used for non-Bluetooth outputs.
- `track.getSettings()` (echo cancellation, noise suppression, auto gain, latency, sample rate, channels, device id) is shown for both
  steps, with the output claim used; if voice processing is reported on, the page re-applies the constraints once and, if it stays
  on, never says "high".
- **Show-relative is now the main Auto-sync** (beeps are the fallback): see `_runListen` / `decideDual`. Both sounds are in one capture so
  the arrival difference is the offset with no mic or output-latency assumption. Two captures must agree. Still **Beta, not validated**: in the simulated room with the
  harness music it did not measure the injected delay correctly (it refused: halves disagreed / second source not heard; same with the 0.6.1 code, so not a regression), and the earlier real-audio-loop test failed. It refuses rather than applies when it cannot hear two separate sources.

**Bug found by an outside reviewer and confirmed:** in the 0.6.2 pre-release the microphone's state was checked after it had been stopped
(`track.stop()` sets `readyState` to "ended" immediately), so every clean run on a real phone failed with "the microphone stopped or
switched" (the simulated room has no real track, so the suite could not see it). The state and device id are now read before stopping;
the route check and the offset are still applied after closing. `demo/mic-track-state-test.js` uses Chrome's real `getUserMedia`
(fake capture device): the previous code fails its clean-run check, the fix passes it, and an early-ended mic, a changed mic id and a
70 ms output shift are still rejected.

## 0.6.7: drift during a session (Bluetooth, Android)

- **Report:** at 0 right, later +165 needed, reload back to 0. The only other thing that changes the offset by itself is the per-speaker memory when the output class flips (reported delay crossing 90 ms); the log's `off` column and "timing changed" events show it.
- **Code (webaudio-player.js `audibleCtxTime`):** latency = `currentTime - (contextTime + (now - performanceTime))` from `getOutputTimestamp`, median of the last 15 reads, history dropped after 3 s without reads (song gaps), a persistent >30 ms change = `latency-step` re-anchor + seek. `sync-engine.js` measures its error with the same estimate, so it cannot see the estimate being wrong. `test/webaudio-player-test.js` section 7: a 165 ms drop in the *reported* latency gives a 164 ms audible error with an engine reading of +2 ms (no lock); with the lock the sound stays in sync (-3 ms) and the ignored change is logged; a real drop to 60 ms (speaker off) is followed after 4 s.
- **Fix:** lock the first stable Bluetooth-sized reading for the session (see CHANGELOG 0.6.7); separate timestamp/fallback histories; keep-alive tone also in the graph; Auto-sync advisory only.
- **Stabilize pass (0.6.7):** latency-class route detection no longer changes the offset (only a real `devicechange` may restore a saved per-output value, with a message); every offset change is logged with a reason; mic baseline matched on engine/recorder/rate/processing/channels/device; WAV export of the last Auto-sync mic recording; "Reset audio clock" button; timestamp vs fallback latency kept in separate histories with a logged, held (3 s) source switch.
- **Across reloads:** a reload builds a new AudioContext and re-reads Chrome's claim, which may differ per load. The locked value is stored per route signature (`phonesync.btDelay.v1`, `routeSig(labels, bt)`), reused on the next load when the route matches (`getStored`/`onLocked` in `webaudio-player.js`; page: `btStoredSec`, `btSave`, `resolveBtStore`), logged beside the fresh claim, cleared by *Re-measure delay*. `?lock=0` disables lock + storage. Weak point: without microphone permission Chrome hides output names, so the key is `unnamed#bt` and all Bluetooth outputs share a value.
- **Still unknown:** whether Chrome on Bill's phone really re-reports the delay (the log's CLAIM / rawNow / ignored columns will say), or the real delay grows without being reported (then the page's own numbers cannot see it; the log's flat claim during an audible drift would show that).

## 0.6.6: the mic changes the audio path (Android)

- **0 is right on Bluetooth (Bill, 0.6.5, Bluetooth speaker next to the FM radio).** `git diff f4755f7 a2724ee` (0.6.4 -> 0.6.5) touches no playback or latency code (`sync-engine.js`, `webaudio-player.js`, server timing unchanged; only UI, Auto-sync and status text), so 0.6.5 did not "fix" the compensation. The 0.6.4 "+265 needed" reading was most likely taken after an Auto-sync run in the same page: opening the mic switches the output path and the reported output delay stayed shifted after the mic closed (54 ms vs 196 ms before, in the 0.6.5 run). The +260 preset is removed.

- **Real data (Android 10, Chrome 158, phone speaker):** output delay reported 195.6 ms before the mic, 186.6 at mic open, 38.9 / 54.2 / 59.6 during the beeps, 54.3 after; raw loop 395.6, claim 54.6, residual 341; track reports 40 ms; result refused (route changed). Other peaks 0 (8/8), +40 (5/8), -42 (5/8): no late, route-dependent peak, so the detector was not choosing the wrong peak in this run.
- **Chromium source** (`media/audio/android/audio_manager_android.cc`, `MakeLowLatencyInputStream` / `MakeAudioInputStream`): on Android before 12 (no per-stream device selection) every mic open calls `SetCommunicationDevice`; the default choice prefers a Bluetooth headset and calls `startBluetoothSco()` (`CommunicationDeviceSelectorPreS.java`). `MODE_IN_COMMUNICATION` is set only when the input has platform effects (voice processing); ours asks for none. A page cannot choose "media mode" (issuetracker 443255997). Opening the built-in mic by `deviceId` avoids the default/Bluetooth choice; whether it keeps A2DP on Bill's phone is untested.
- **Correcting by the output-delay change:** residual 341 - shift 157 = 184 ms, which still contains the unknown mic delay. It cannot be checked against the by-ear truth (phone speaker at 0) without knowing the mic delay, so it is shown, not applied.
- **Capture timestamps:** `MediaStreamTrackProcessor` gives `AudioData.timestamp` = Chrome's estimated capture time, page-relative (`kBreakoutBoxExposePageRelativeAudioCaptureTime`, `media_stream_audio_track_underlying_source.cc`). The page times the beeps with it on a clone of the mic track; "loop by capture time" = capture arrival - when the engine believed the beep audible. If Chrome's estimate includes the mic delay, on the phone speaker this should be near 0 (by-ear truth). Simulation only checks the plumbing (no real mic delay there): 229/226 ms vs graph 228 ms.

## 0.6.5: by-ear first, differential Beta, long window

- **Sign.** The sync engine plays at `pos + userOffset + globalOffset`: positive = the phone plays further into the song = EARLIER, which compensates sound that arrives late (Bluetooth). A radio that lags the show would need a NEGATIVE offset, so it cannot explain a Bluetooth phone needing +265. Real check: phone speaker at 0 next to the FM radio was in sync, so `global_offset_ms` stays 0.
- **Differential formula.** `offset = (loopBT - loopSpeaker) + claimSpeaker - claimBT`. The microphone's delay cancels. The speaker loop comes from a separate run with Bluetooth OFF (saved in `phonesync.micLat.v2`), because Android routes everything to Bluetooth while it is connected. The built-in speaker's own claim error is assumed 0. With the real numbers (492.5 - 496.2) + 48.4 - 308.7 = -264, which is wrong because the BT loop should be ~1020 ms: the detector took a route-independent peak.
- **Detector.** Search window now claim - 0.3 s .. claim + 2.0 s, recording tail 2.6 s. The ambiguity check (earlier rival >= 0.4, later >= 0.9 of the best alignment) refuses instead of guessing. Details shows the top three alignments. Simulated 230/600/900 ms routes measure 221-236 / 601 / 898 ms (`node demo/autosync-browser.js --only long`).
- **Not known:** what the real phone's wrong early peak was (leakage, sidelobe, other). The next Details screenshot ("other peaks") will show whether a later, route-dependent peak exists.
- **Show-relative** is host/debug only (`?debug=1`): visitors do not hear the FM, their reference is the lights.
- **Start delay:** `sync-engine.js` learns `seekLeadSec`/`startLeadSec` per session (starts at 80/120 ms, shrinks by feedback), so it corrects the player's start delay within the first songs of a visit. It is not saved between page loads.

## 0.6.4: show-relative, first real-phone run and what was wrong in the simulation
Real run (Android, Bluetooth speaker ~306 ms output delay, FM radio beside it): captures x, x, x, one clean reading of -41.5 ms, nothing
applied. Findings: (1) the Details labels were the beep labels (engine null, tries x, mic delay assumed, Bluetooth guess no): fixed; the
mode does not use the microphone delay at all. (2) The simulation could not have caught real problems: its music repeated every
second (ambiguous), its simulated phone was not connected to the room after the first second, and the "phone" detector accepted
residue 4 ms from the radio's peak (a false "two sources" answer when the phone was inaudible). All three fixed; with non-periodic
music (`tools/make-nonperiodic-media.py`, `--only listen` / `--only auto`) the simulated 210 ms phone-vs-radio gap measures 196-211 ms.
(3) One tap now does up to 4 captures until two agree within 20 ms. Real-phone behaviour with the radio and the Bluetooth speaker
side by side is still unproven: only the arrival *difference* matters, so close speakers are fine, but the phone's sound must be loud
enough to stand out from the radio when it is not muted (the first half of each capture).

## Cars, Bluetooth, CarPlay
- It measures what comes out of the chosen output, so Bluetooth/car delay is included. Connect the phone to the car/headset
  first, then tap Auto-sync with the phone near the cabin speakers.
- The page prefers the phone's **built-in microphone**. Opening a Bluetooth/car microphone can switch the link to the
  phone-call profile (HFP) which changes the delay; if only a Bluetooth microphone exists it warns.
- **Untested on real hardware**: Bluetooth, CarPlay/Android Auto and head-unit DSP. The `+220 ms` preset idea in `docs/09`
  remains a manual starting point.
- Plain FM radio: the lights and the FM radio are effectively on time (`docs/09`), so the phone is the one to move.

## Show-relative "listen to the radio / speakers" (Beta; first choice since 0.6.3)
The phone and a radio/speaker play the same show; the phone mutes itself for the second half so the two can be told apart,
and it measures phone-vs-radio directly (no microphone-delay term). `tools/make-marker.js` makes a 24 s marker file for FPP
to play (chirps spaced so that no shift up to 1.2 s lines up two bursts). **It works in the simulation but failed the real
audio-loop test** (the window with both sounds did not correlate, so the halves disagreed). It therefore refuses rather than
guess (it never applied a wrong number in any real-loop run, except one early run on periodic synthetic music that reported
"0 ms"; an exclusion zone around the radio's own peak was added afterwards). Treat it as Beta: the big Auto-sync button tries it first and falls back to the beeps; it never applies from one capture.

## What was tested (and how real it is)
| Test | What it is | Result |
|---|---|---|
| `test/calibrate-dsp-test.js` | **Simulated** signals: a made-up room (direct + reflections), noise from 30 to -10 dB SNR, 300 ppm clock error, dropouts, clipping, music masking, noise-only | single-source: error 0.0 ms median, 0 wrong accepts, 0 false accepts on noise-only (200 trials). Two-source: 0 wrong accepts. The assumed mic delay (10-45 ms real vs 25 guessed) gives offset error p50 9 / p95 19 / max 22 ms |
| `demo/autosync-browser.js` (no `--rig`) | headless Chrome, real page, **simulated** room hook | UI flow, insecure page message, denied mic, silent mic, refuse/accept logic. Its absolute numbers are not trusted (the simulated claim varies 20-40 ms) |
| `demo/autosync-browser.js --rig` | **real Chrome audio**: Chrome plays into a private PulseAudio sink, N loopback stages (about 30 ms each, ground truth measured by recording both ends), back into Chrome's real `getUserMedia` | adding 7 loopback stages (measured ground truth about 201-243 ms across loads) moved the measured delay by within about 1-20 ms of the truth; both engines; high confidence, 1 try. Proves the timing chain and the claim-vs-arrival maths on a real browser audio stack |
| `demo/autosync-https.js` | the **real add-on image** (nginx TLS in front of the server, test certificate for a placeholder name, fake FPP MultiSync) + real Chrome + the real audio loop | secure context, wss, show timing, Auto-sync over https: PASS (measured +31 ms for a 30 ms loop) |
| Add-on image checks | self-signed certificate: matching name, wrong `domain`, empty `domain`, missing files (falls back to http), certificate with 5 days left | `config.json`/log messages as designed |

**Not tested:** any real phone (microphone latency, speaker, noise), Bluetooth/CarPlay/head units, real iPhone/Safari,
a real DuckDNS/Let's Encrypt certificate, UniFi DNS and the guest firewall, a loud real-world environment.
The PulseAudio loop has no room acoustics, so the DSP's robustness to reflections comes only from the simulation.

## Files
`www/calibrate.js` (DSP, UMD, tested in Node and the browser), `www/auto-sync.js` (orchestration), `www/index.html` (UI),
`tools/make-marker.js`, `demo/pulse-rig.sh` + `demo/rig-truth.sh` (the private PulseAudio room).
Run the rig: `XL_RIG_DIR=/tmp/xl-rig demo/pulse-rig.sh start; eval "$(XL_RIG_DIR=/tmp/xl-rig demo/pulse-rig.sh env)"`, then
`NODE_PATH=demo/node_modules node demo/autosync-browser.js --rig`; stop it with `demo/pulse-rig.sh stop`.

## 0.6.8: verified total instead of stored guesses
- Second review (ChatGPT, on cac7363) reproduced with the real `WebAudioPlayer` that the 0.6.7 persistent lock can keep or restore a wrong first reading (135 vs a true 300 ms = 165 ms). Accepted: lock off by default (`?lock=1` = in-session only, divergence > 30 ms logged), unverified latencies never stored, only "Sounds right, remember this" stores {applied claim, user offset} for a named output.
- Auto-sync residual uses the player's applied latency (`AutoSync._outLatencySec`), the raw browser reading is only for the route watch (`_rawOutLatencySec`).
- `decideOwn`: no "Bluetooth is never early" rejection; `minMs` -600.
- `locateTrain`: refuses recordings whose beeps show two delays (some beeps displaced by one common amount, peak stronger than at the fit). Same DSP test output as before on all simulated rooms; `test/fault-injection-test.js` covers 80-250 ms steps.
- The pushed 0.6.7 add-on shipped stale `phonesync/app/www` (sync script not run): fixed in 0.6.8; check with `sh test/addon-sources-in-sync.sh` before every push.

## 0.6.9: one compensation controller, nothing unverified persists
- Third review (ChatGPT, on 1bfcf2b), all three findings confirmed in the source before fixing: (1) the verified total was re-derived only at start / device event (`index.html` `restoreVerified` callers); (2) `setOff()` wrote `phonesync.offsetMs.webaudio` and `loadOff()` restored it; (3) `auto-sync.js` searched `claimIdx - 0.3 fs` while `decideOwn.minMs` is -600.
- `WebAudioPlayer` has two modes. Automatic: applied latency = the browser's estimate (`_followCtxTime`, as before). Calibrated (`setVerifiedMs(total)`): applied latency = the verified total; the browser claim is still measured (`claimLatency`) and logged, never applied. Total compensation = applied latency + the engine's user offset, so a tap on top still works and Auto-sync's residual (measured against the applied value) lands in the same user offset.
- Leaves calibrated mode only through `releaseVerified` (real route change, Reset Bluetooth compensation, undo).
- Persistence: Web Audio offsets are session-only; `phonesync.verified.v1` holds `{totalMs, claimMs, t}` keyed `engine@output names` for named outputs. Chrome on Android usually gives no output names, so a verified total is then held for the visit only.
- `XLCal.LIMITS` / `searchWindowMs(lInMs, minMs, maxMs)`: lo = minMs + mic delay - 50 ms margin (at least 300 ms before the claim), hi = maxMs + mic delay + 50 ms (at least 2 s after). The chirp signal and formulas are untouched until real WAVs are analysed.

## 0.6.10: look before tuning (mic test, three signals, strict microphone)
- Fourth review (ChatGPT, on 532d339). The pipeline has four stages: (1) the microphone delivers real samples, (2) the phone's own chirps are recognisable in them, (3) the delay is measured, (4) it is compensated. Releases 0.6.5-0.6.9 worked on 3 and 4. Stage 1 and 2 had never been shown on Bill's phone, and Android's voice processing (echo cancellation, noise suppression, AGC), a call-mode route or a speaker/microphone filter could remove the 120 ms chirps. (The review also cites an August 2026 Chromium change about the Android capture preset keeping AGC when echoCancellation is off; that was not checkable from here and is treated as a reason to look, not as a fact.)
- `www/mic-test.html` is the stand-alone instrument: voice level meter, listen-only mode, self-play through the current output, per-signal detection (FOUND / MISSING / REJECTED by rule), waveform, spectrogram (1024-point Hann, hop 512, 0-8 kHz), the four stages reported separately, granted `track.getSettings()`, WAV and text report. Detection is the same `locateTrain` as Auto-sync, so a FOUND here means Auto-sync would have found it too.
- `XLCal.makeSignal(name, fs)`: `sweep120` (default, identical to `makeTrain`), `sweep400`, `noise500`. A signal is a train of 8 identical bursts with the usual irregular gaps; `locateTrain` correlates one burst, whitened inside the signal's own band (`train.xcorrBand`; the default keeps 600-6500 Hz). Coded noise is a sum of sinusoids on a 2 Hz grid with seeded random phases, so it is defined in continuous time and a listening phone at a different sample rate builds the same template. Per-signal results of `test/signals-test.js`: found within 0.01 ms in clean captures; the 500 ms noise has about 10 dB less SNR in `locateTrain`'s own measure than the sweeps at the same peak level (it spreads its energy over a wider time and has no sharp peak) but a long, flat-spectrum burst is less likely to be treated as speech or music by a voice-processing stage; whether any of this matters on a real phone is the open question.
- `AutoSync.getMic(extra, strict)`: strict = `{exact:false}` for the three processing flags; `OverconstrainedError` is reported with the constraint name and the plain request is used instead. `micReport()` gives the one-line summary also shown in Details.
- The worklet is registered once per AudioContext (`workletReady`): see the changelog entry for what it did before.
- The capture-timestamp analysis runs before and independently of the primary detector (`_runOwn`).

## 0.6.11: capture-timestamp Auto-sync, speaker baseline, robust claim
- Primary measurement = capture-timestamp loop `L = capture arrival of the chirp - wall time of its scheduled start` (`gw(startedCtx)`), independent of any browser claim. Differential `D = L(bluetooth) - L(speaker baseline)`; total `T = D + claim(speaker, before the mic)`; claim check `T - claim(bluetooth, before the mic)`. Bill's phone: L 38 / 332, D 294, T ~324, claim ~305 -> +19 ms, under 25, "confirmed".
- `XLCal.decideCapture(inp)` and `pickCapturePair` (calibrate.js, `CAP_LIMITS`): two different signals within 10 ms (5 ms for "high" plus a consistent graph cross-check within 50 ms plus a stable pre-mic claim); `needBaseline` when none; refusals for a loop over 1500 ms, total outside -50..700 ms, a baseline loop over 400 ms. Output includes `action: confirmed | apply | none`.
- `WebAudioPlayer.preMicClaim()` (ring of smoothed claims, >= 8 reads in 20 s, stable = range under 40 ms), `holdForMic(true/false)`: the applied latency is held at the pre-mic claim (or the verified total) while the mic is open; the ring is cleared afterwards.
- `AutoSync.loadCapBase / saveCapBase / forgetCapBase` (`phonesync.capBase.v1`; strict key label + rate + microphone settings); `_finishCapBase`, `_finishCapOwn`, `_commitCap`; the page applies via `applyMeasuredTotal` -> `setVerifiedMs` (+ Undo). `?capflow=0` turns the new flow off; `?signal=` still forces one signal.
- Robust claim (`_robustClaim`, `noteDisturbance`): 25 s median, reads under 100 ms ignored on a Bluetooth route, 3 s quarantine after resume / visibility / clock jump / device change / mic close, step followed only after 10 s above 30 ms (the first 12 s of a window follow the median freely). Held value survives `_resetLat`; only a real route change clears it.
- Unverified risk: the call-mode (SCO) path during the microphone window might have a different delay from the A2DP music path. The result is flagged `callMode` in Details, is applied session-only in calibrated mode with Undo, and the by-ear "Sounds right" remains the authority. Check it against the lights.

## 0.6.12: unnamed outputs, same-class comparison, guided UI
- `AutoSync.matchUnnamed(list, fp)` / `addUnnamed` / `loadUnnamed` / `saveUnnamed` (`phonesync.unnamedVer.v1`): fingerprint `{cls, claimMs, ch, sr, baseMs, label, groupId}`; restore within 25 ms, prompt otherwise (same class), nothing for `local`; max 5, newest first; re-verifying within 25 ms replaces a profile.
- `WebAudioPlayer.stableClaim()`: the robust (25 s median) claim once >= 40 reads over >= 8 s exist and outside the distrust window; also maintained in calibrated mode. The page polls it once per second after listening starts (and again after a real route change to an unnamed output).
- `captureArrival`: a capture rate different from the graph rate rebuilds the reference with `XL.makeSignal(name, captureRate)`; `captureSr` / `graphSr` / `resampled` are reported.
- Post-mic check (`AutoSync._postMicClaim`, `_checkPostClaim`): waits ~5.5 s after the mic closes, `wap.freshClaim(3000)`; class change or > 40 ms from the pre-mic claim = `outputChanged`, not applied; with no same-class pre-mic claim the post-mic claim is the comparison (`compareClaimMs`).
- `decideCapture`: `measuredClass` (total >= 130 ms or differential >= 80 ms = bt); a pre-mic claim of the other class is not compared (`noCompare`, `preClaimOtherClassMs`), the total is applied, level at most "ok"; the page logs the comparison later against `stableClaim()`.

## 0.6.13: Step 1 uses a fresh output reading
- `WebAudioPlayer.noteRouteChange(why)` clears the 20 s claim ring and the 25 s smoother (`_routeAt`); `preMicClaim` only uses later reads. Called on `devicechange` (even when the latency lock is off) and when the output class flips.
- `AutoSync.freshSpeakerClaim` / `_ensureSpeakerRoute`: Step 1 waits ~4 s if the output just changed ("Checking the speaker..."), then decides from the route probe taken just before the mic. Refuses only if that fresh reading is still >= 130 ms; the value is in the message and the timing log. `_finishMic` no longer uses `outLatMs` for this check.



## 0.6.14 diagnostic: AudioContext latency hint A/B/C

Use the secure player URL with `?engine=webaudio&latency=interactive&debug=1`, then repeat with `balanced` and `playback`. Each reload creates a new context. Switch Bluetooth off, keep the same volume/position, start the player and run Step 1. Copy Details and the timing log; repeat three times per mode. Run the matching standalone mic-test page with `?latency=interactive`, `balanced`, and `playback` (self-test), without running the player in another tab. Compare base/output latency, capture-loop and graph-loop times, and audible show sync at zero. The hint is requested, not a guaranteed hardware buffer setting. A different round trip alone cannot distinguish output buffering from capture/timestamp bias. Baselines and verified profiles are isolated by hint; use `?latency=default` to return to playback. One-button calibration remains experimental and is not enabled by this change.
