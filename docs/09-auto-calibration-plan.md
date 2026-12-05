# 9. Auto-calibration ("chirp" / mic sync): plan and blockers

> **0.6.29 context:** Historical design plan, superseded for actual use by [doc 20](20-chirp-calibration.md). Current capture-based calibration uses a saved Step 1 baseline and session-only Step 2; manual trial/confirmation replaces persistent vehicle profiles.

Status: **built in 0.6.0** (one-tap "Auto-sync timing", plus an experimental "listen to the radio" mode). What was built, how it
was tested and what is still untested on real phones is in `docs/20-chirp-calibration.md`; the HTTPS prerequisite is
`docs/19-https-duckdns-and-guest-dns.md`. The rest of this page is the original plan and background.

The manual offset slider stays as the fallback, and as the override after
any automatic result.

## 9.1 What actually needs calibrating
`sync-engine.js` already holds `audio.currentTime` within about 2 ms
(median) of the show clock. Real-fppd tests put it 5–6 ms from fppd's
position.

What it cannot see is the **output latency L_out**: the time from
`currentTime` to sound coming out of the speaker the listener hears.

| Output path | Typical L_out | Notes |
|---|---|---|
| Phone speaker / wired | 10–40 ms | Fairly stable per model |
| AirPods / BT headphones (A2DP, AAC) | 150–300 ms | Varies by codec, device and firmware |
| Car BT (A2DP) | 150–350 ms | Some head units add DSP delay |
| CarPlay wireless | 150–300+ ms | |
| CarPlay wired | 30–100 ms | |
| FM (show transmitter → car radio, analog) | ≈ 1–10 ms | Car DSP may add some. HD Radio blend delay (seconds) only applies to stations broadcasting HD, which a hobby FM transmitter doesn't, so plain analog FM is effectively "on time". |

So the **lights and the FM radio are effectively the reference**. Phones
must play **L_out earlier**, which is what the existing per-phone offset
does. Auto-calibration only needs to **measure L_out** and store it per
device and output route.

## 9.2 Method A: loopback against the known track (no chirp)
1. The user taps **Calibrate** (a user gesture, needed for the mic and
   AudioContext on iOS).
2. Call `getUserMedia({audio:{echoCancellation:false, noiseSuppression:false, autoGainControl:false, channelCount:1}})`.
   Feed it into an `AudioWorklet`, `ScriptProcessor` as fallback, and record
   3–4 s while the show plays normally. Each mic sample is stamped with
   `AudioContext.currentTime`, mapped to `performance.now()` with
   `ctx.getOutputTimestamp()`. The input stream's own latency comes from
   `track.getSettings().latency` where available.
3. Take the same span of the **known track**: fetch the mp3 (already cached
   by the player), `decodeAudioData`, and slice it around the show positions
   that were playing. Better still, decode only a Range-fetched slice of
   about 6 s.
4. Resample both to about 16 kHz, band-limit to 300 Hz–6 kHz, run
   **GCC-PHAT** via FFT, and take the peak. The peak lag is the arrival time
   of the phone's own output, relative to where `currentTime` said it was.
5. lag = L_out + L_in, where L_in is mic input latency. Subtract an L_in
   estimate:
   - `getSettings().latency` where available;
   - otherwise a per-platform table, about 10–25 ms for a built-in mic.
6. Repeat 3×. Accept only if the peak-to-sidelobe ratio passes a threshold
   and the spread is under 10 ms. Then set the offset and show "Calibrated
   for this output: −212 ms ±6".

**Cost:** about 300 lines of JS. FFT of 64k points × 3 takes milliseconds
on any phone. No server changes; the music is already served.

**Why no chirp:** the show music is a known, broadband signal, and the
listener hears no beep. A chirp only helps between songs or during quiet
passages. The fallback is a short 1–4 kHz log-sweep calibration file,
played **through the same `<audio>` element**. A WebAudio path has
different latency on iOS, so the sweep must go through the element.

## 9.3 Method B: dual-source (cancels the mic's own latency)
If the mic hears **both** the reference (FM car radio or show speakers) and
the phone's output, in one recording:
- two correlation peaks: one against the reference, one against the phone
  output;
- Δ = (phone peak − reference peak) is independent of L_in and of any
  `AudioContext` clock-mapping error;
- with the reference at about 0 (analog FM), Δ = the remaining offset
  directly.

Flow: "Tune your radio to 88.x, phone volume up, hold the phone between the
two, tap Calibrate".

The two copies of the same music are only 100–300 ms apart, so separating
them works by searching the correlation in two windows:
- one around the lag predicted for the reference (show time + 0);
- one around the phone's current offset.

The two peaks must be well apart, i.e. more than about 20 ms. Otherwise the
phone is already close and the measurement needs no correction.

This is the more accurate method when an FM radio or outdoor speakers are
near.

## 9.4 Foreseeable blockers (must be tested on real devices first)
1. **iOS audio session changes when the mic opens.** WebKit switches the
   session to play-and-record (`PlayAndRecord`) while a capture track is
   live. Known effects:
   - playback **ducks** (gets quieter);
   - it can **route to the earpiece** instead of the loudspeaker;
   - in some iOS versions it stays in "call" mode after the track stops
     (low volume until reload).

   Calibrating **changes the very path being measured**. Mitigation:
   measure, `track.stop()`, then re-check `audio.volume` and routing. We may
   need to rebuild the `<audio>` element after calibration, or ask for a
   page reload. Exact behaviour per iOS version: **test on the real iOS
   versions the visitors use.**
2. **Bluetooth goes to HFP while the mic is open (the big one).** With
   AirPods or car Bluetooth connected, iOS (and Android) usually takes input
   from the BT headset mic, which switches the link from A2DP to **HFP/SCO**:
   - mono, 16 kHz;
   - **different latency**, often lower or higher by tens of ms;
   - phone audio in the car turns into "call" quality for that moment.

   The measured L_out would be HFP's, not A2DP's.

   Possible workarounds:
   - pick the built-in mic via `enumerateDevices()` + `deviceId`. iOS
     Safari's device list and whether the choice keeps A2DP output are
     uncertain and need testing;
   - Method B with the phone's built-in mic. Same problem if iOS still
     prefers the BT mic;
   - fall back to presets or the guided manual method below.

   Expect **BT/CarPlay auto-calibration to be unreliable on iOS**, and
   possibly fine on some Android devices.
3. **CarPlay:** the mic is the car's mic, with its own unknown processing
   and latency. The car also applies its own echo cancellation and noise
   suppression for calls, and the web constraints don't reach it. Treat
   CarPlay as "presets + manual" unless testing shows otherwise.
4. **Are the constraints honoured?**
   - Chrome Android honours `echoCancellation:false` and the others.
   - iOS Safari has historically applied voice processing anyway on some
     versions. With EC on, the phone's own output is *cancelled* from the
     mic signal, which defeats Method A.
   - Check `track.getSettings()` after opening; if EC is still true, use
     Method B only.
5. **Speakerphone vs earpiece:** see 1. Method A needs the phone's output
   to reach its own mic. When output is BT, that only works if the car or
   headphone speakers are audible to the phone's mic, which is fine in a
   car and not with AirPods in the ears. **AirPods-in-ears → Method A
   impossible.** Use Method B with show speakers, or presets.
6. **FM and car DSP delay:**
   - Analog FM ≈ 0 on most radios.
   - Some head units add 20–100 ms of DSP (EQ or "surround"), and the lights
     don't.
   - HD Radio blend delay only applies to HD stations, which a hobby FM
     transmitter doesn't send.
   - If a car radio lags, Method B calibrates the phone to the *radio*, not
     the lights. Acceptable: the listener hears consistency.
7. **Noise:** outdoors (wind, engines, other cars' radios playing the same
   music at other delays) adds false peaks.
   - Require a peak-to-sidelobe ratio check.
   - Reject results more than 400 ms from the slider's current value.
   - Allow a retry.
8. **Permissions and UX:**
   - The mic prompt appears on every visit. iOS remembers it only per
     session unless the user changes site settings.
   - The prompt is scary for a holiday light show. Use clear copy: "used
     for 5 seconds to measure your speaker delay, nothing is recorded or
     sent".
   - Secure context is required: done (doc 08).
   - Within an iOS captive-portal mini-browser (CNA), `getUserMedia` is not
     available. The welcome page already hands off to Safari or Chrome.
9. **Privacy:** process locally in the page, never upload audio, and say
   so. Only the resulting number is stored, in `localStorage`, keyed by
   output device label where `enumerateDevices` gives one.
10. **Route changes:** `devicechange` events tell us when the output
    changes (AirPods connected, car connected). Then drop back to the stored
    value for that route, or prompt to recalibrate.
11. **Streaming change pending (doc 06):** if Bill picks chunked or
    "stream-like" delivery, the page won't have the whole file. Method A
    then decodes the chunk it has; no blocker.

## 9.5 Proposed build order (next round)
1. **Guided manual calibration.** This is cheap and works everywhere,
   including CarPlay and AirPods. The phone plays a click track (one click
   per second, via the same `<audio>` element). The show's *lights* flash
   in time: FPP plays a 10 s "calibration" sequence/playlist. The user drags
   the slider until click and flash coincide.
2. **Route presets.** Default to:
   - **+220 ms** for BT/CarPlay-wireless (positive = audio is played earlier, the
     player's "cars are usually late: tap +" convention), guessed from `enumerateDevices`
     labels or the `AudioContext.outputLatency` hint where implemented;
   - 0 for built-in speakers.
3. **Method A** behind a "Calibrate with mic" button. Built-in
   speaker/wired first, where it is most reliable. Then field-test BT and
   CarPlay to decide whether to offer it there.
4. **Method B** for visitors next to outdoor speakers or with FM on.
5. A **test page** (`/calib-test.html`) that logs `getSettings()`, routing
   and peak quality. Bill runs it on his own iPhone, Android, AirPods and
   CarPlay before the season, which answers blockers 1–5 in about 15
   minutes.
