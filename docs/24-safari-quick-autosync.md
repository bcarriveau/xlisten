# Safari Quick Auto-sync investigation

Started December 6, 2026. Branch `safari-quick-autosync`, forked from stable 0.6.67. No production playback changes. Android behavior must remain unchanged.

## Research

- [WebKit Safari 18 beta](https://webkit.org/blog/15443/news-from-wwdc24-webkit-in-safari-18-beta/) introduces worker-side track processing. [MDN MediaStreamTrackProcessor](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrackProcessor) distinguishes video-oriented standardized behavior and Chromium's historical main-thread audio-capable variant. Probe actual audio frames; constructor availability is insufficient.
- [Safari 26 WebCodecs support](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) adds audio codecs, not proof that microphone capture timestamps are available or page-relative.
- [AudioWorklet currentFrame](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletGlobalScope/currentFrame) and [currentTime](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletGlobalScope/currentTime) describe the graph render clock, not necessarily hardware microphone acquisition.
- [AudioContext outputLatency](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency) and [getOutputTimestamp](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/getOutputTimestamp) provide output estimates. Check actual support and stability instead of assuming correct physical latency.
- [WebKit bug 221334](https://bugs.webkit.org/show_bug.cgi?id=221334) records microphone/Bluetooth Web Audio disruption; [bug 326286](https://bugs.webkit.org/show_bug.cgi?id=326286) includes a recent iOS report of microphone/echo cancellation related crackles. These are issue reports, not proof that every iPhone is affected. Test EC/NS/AGC off and log actual granted settings.
- Apple native AVAudioSession inputLatency is not a browser API. Do not substitute a fixed microphone delay.

## Initial exact-code simulation

Used the released makeQuickTrain, quickCaptureReadings and quickCaptureDecision at 48 kHz, synthetic timestamped PCM, reproducible background noise, known combined delays. Unknown input/clock bias is deliberately modeled as an extra shift in the recording. Results:

| Simulated output delay (ms) | Simulated input/clock bias (ms) | Recovered combined estimate (ms) | Pair spread (ms) |
|---:|---:|---:|---:|
| 310 | 0 | 310 | 0 |
| 270 | 40 | 310 | 0 |
| 190 | 120 | 310 | 0 |
| 100 | 210 | 310 | 0 |
| 24 | 0 | 24 | 0 |
| 24 | 40 | 64 | 0 |

The first four cases are observationally identical in this model. Excellent two-signal agreement cannot separate input bias from actual output delay. Do not automatically apply a worklet round trip as an output-only measurement. This is a mathematical counterexample, not a WebKit or hardware simulation. The same caveat applies to any unvalidated absolute capture clock.

## Staged test strategy

1. Keep standard Safari playback intact. Inspect existing mic-test and element/Web Audio routes. Create a diagnostic-only feature probe for main-thread and worker track processors, actual AudioData production/timestamp origin, frame continuity, worklet clock, output timestamp and outputLatency, granted mic settings, and audio-session state before/during/after. No calibration application or uploaded recording.
2. Use existing signal and correlator with simulated input bias, drift, timestamp jumps, route changes, sample-rate conversion, echo and noise. Reject invalid clocks and unknown bias rather than manufacture certainty.
3. Run the real page in Playwright WebKit with synthetic input/known delay, including permission denial, idle-to-playing, confirmation, stop/listen and background/resume. Linux WebKit uses a different media backend than iOS; it is only a browser-level test. Local environment currently has Chromium but no Playwright WebKit executable.
4. When available, use a single focused real iPhone session for capability report, speaker and Bluetooth; then wired/wireless CarPlay while parked, check after microphone closes. Compare music to lights, not just internal timing. Keep the element player as fallback.
5. Use Dot only for a specific batched task that needs a checkout-capable browser computer (e.g. current screenshots or WebKit bench), not a continuous search or repeated retries. No Dot task started.

Acceptance: one clear Quick UI, no speaker baseline if reliable timing evidence permits it, preserve manual/precision fallback, no automatic output correction from unknown input bias, no regression of Android, no master merge before evidence supports it.

## 0.6.68 diagnostic and first hardware observations

The Mini 4/iPadOS 15.8.8 played the show through W-KING D320 on Web Audio with manually adjusted timing; standard playback drifted by ear. Calibration sounded distorted from the iPad speaker even though Control Center showed Bluetooth selected. Refresh restored the Bluetooth path. These are observations on legacy hardware, not current iPhone results.

Modern target: Safari 26+ exposes AudioData but the standardized worker processor is video-oriented ([Mozilla explanation](https://blog.mozilla.org/webrtc/unbundling-mediastreamtrackprocessor-and-videotrackgenerator/)); Safari 26 offers default speaker exposure ([WebKit release notes](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)). [Bug 282939](https://bugs.webkit.org/show_bug.cgi?id=282939) reports auto before getUserMedia then play-and-record as a possible route workaround; not guaranteed. The new local `/safari-probe.html` compares this against the existing play-and-record-first approach. Report actual audible route before/during/after, session, graph clock, granted settings and worker/main processor behavior. No hardware clock trust inferred. Mock tests covered denial, cleanup and timestamp rejection; actual Safari execution pending.

## Physical Safari Lab 0.6.68 probe — December 6, 2026

iPad Mini 4, iPadOS 15.8.8, Safari 15.6.8, W-KING D320. Trusted HTTPS. Both modes have audioSession=false, outputLatency=false, outputTimestamp=true, worklet=true, mainProcessor=false; worker transfer rejected DataCloneError. Thus record-first and auto-first have identical audio-session operations (no-ops) on this device; do not attribute differences to the strategy.

| Field | Record-first | Auto-first |
|---|---|---|
| Before mic | clean Bluetooth | clean, loud Bluetooth |
| During/after | Bluetooth garbled (user's later clarification) | Bluetooth much softer |
| Granted mic rate | 16000 Hz | 44100 Hz |
| Graph sample rate | 44100 Hz | 44100 Hz |
| Sweep / noise found | 2/5 / 0/5 | 5/5 / 5/5 |
| Sweep / noise SNR | unavailable | 26.76 / 18.12 dB |
| Graph lag estimate | invalid | 380.74 / 380.88 ms (lagSamples/44100 + recordingStartCtx - scheduledStartCtx) |
| Recorder discontinuity | none reported | 3163.72 ms initial gap; possibly early worklet timestamp at zero, not established as loss during train |
| Reported devicechange | none | none |

Both runs have implausibly tiny outputTimestamp.contextTime versus currentTime, e.g. 0.0002483 s versus 10.597 s. Do not use these timestamps as output latency. AudioContext advanced 134 ms over 506 ms and 395 ms over 749 ms during the respective post-mic startup intervals. Not proof of a persistent clock rate change. Graph lag includes unknown input latency and cannot validate normal music playback latency, especially after route/quality changes. No adjustment applied. Second pair difference ~0.134 ms is repeatability only; skew ~1180 ppm on both trains. Speaker manufacturer confirms built-in hands-free microphone (https://w-kingaudio.com/products/w-king-d320-40w-compact-bluetooth-speaker-for-travel). A hands-free profile is plausible but neither active physical microphone nor Bluetooth profile was measured. No devicechange events despite audible changes, so event absence does not verify route stability.

Modern iPhone remains priority. Next useful evidence: actual mic identity (track label and enumerated inputs with IDs removed), sample rate, audio-session state and clock continuity before/during/after; compare internal-mic request versus default, and fresh context after capture versus original context. WebKit issue 282939 documents a possible playback -> auto reset after capture, but actual modern hardware validation is required. Do not repeatedly test legacy device or change stable playback solely for this result.
