# 13. Android Chrome: audio stops when the screen goes off (0.4.1)

> **0.6.29 context:** Historical background-playback research. Current physical lock-screen, track-change and extended cellular tests remain open; successful short listening trials do not prove background behavior. See [doc 22](22-release-validation.md).

## Symptom (Bill, Dec 2 2026)
Web Audio engine (`?engine=webaudio`, 0.4.0), Android Chrome, plain HTTP: "closer most of
the time", but "the audio stops shortly after the screen goes off". Screen Wake Lock is not
available (secure contexts only, and the page is on `http://<HA IP>:8099`), so the fix cannot
rely on keeping the screen on.

## What is documented / reported
- **Android treats a page as "playing media" only when an HTMLMediaElement plays.** That is what
  starts the media notification / foreground service that keeps Chrome alive in the background.
  Web Audio alone is just an app making sound from a backgrounded process. A user report against
  another app (bookorbit #2124, Nov 2026, Chrome 156 / Android 16) shows exactly our symptom:
  audio from `AudioContext` only keeps playing for the already-queued part, then stops; logcat
  `AudioHardening background playback would be muted for com.android.chrome ... level: partial`;
  `dumpsys media_session` has no Chrome session. Their **verified workaround**: loop an inaudible
  (+-1 LSB, so not digital silence) **10 s** WAV in an `<audio>` element while the context runs;
  the media notification appears, `dumpsys` shows PLAYING with the screen off, and the page keeps
  running for minutes. They note Chrome only shows the notification for media of at least ~5 s, and
  say they have **not** verified that a MediaStream source gives a notification.
  (Third-party report, one device; not Chromium documentation.)
- The StackOverflow question 69474801 and Firefox bug 1719183 describe the same split: element
  playback survives backgrounding, bare AudioContext does not (Firefox fixed theirs in 2021).
- `AudioContext.state` can become **`"interrupted"`** (Web Audio spec; Chromium
  `audio_context.cc`): the browser, not the page, paused it. `resume()` on an interrupted context
  rejects with `InvalidStateError`; the browser moves it back to `running` itself when the
  interruption ends. A context interrupted while `suspended` stays `suspended` until `resume()`.
  So the page must (a) watch `statechange`, (b) retry `resume()` and (c) not trust the old position.
- Chromium's intensive timer throttling (hidden pages: timers once per minute after 5 min) exempts
  pages that play audio. With a hidden page, ordinary timers still run at most once per second:
  the controller's 200 ms tick becomes ~1 Hz while the screen is off (inferred from the throttling
  rules; slower decisions, not wrong ones - the rate slew is limited per step).
- Chromium `track_audio_renderer.cc`: a MediaStream played in an element is re-timed through an
  `AudioShifter` (20 ms clock accuracy) into its own output sink with its own buffer size.

## What is inferred (needs the phone to confirm)
- That a looping keep-alive element is enough on Bill's phone (works on the reporter's Android 16 /
  Chrome 156; Android versions differ in how strict background audio is).
- That a MediaStream element (`?route=stream`) also gets the media notification (infinite
  duration, audible), and what extra latency it adds. The estimate is 40 ms (`streamMs`), from the
  AudioShifter above; the real value depends on the phone.
- That Media Session `play` can resume a context from the lock screen without a tap (Chrome treats
  action handlers as user activation; not verified here).

## What was built
`www/webaudio-player.js`, `www/sync-engine.js`, `www/index.html`:

1. **Keep-alive element (route `keepalive`, default).** `unlock()` (inside the tap) resumes the
   context and plays an `<audio>` that loops a generated 10 s +-1 LSB WAV. The show audio still goes
   straight to `ctx.destination`, so `getOutputTimestamp()` stays exact (the same measurement that
   made Web Audio "closer"). The element keeps playing between songs and while the show is idle, so the
   page stays alive and can start the next show with the screen off.
2. **MediaStream route (`?route=stream`)**, as requested: `source -> MediaStreamAudioDestinationNode ->
   element.srcObject`; the element *is* the output. The context's own timestamp then describes a
   device nothing plays to, so `streamExtraMs` (40 ms default; `?streamMs=NN` to change, remembered)
   is added to the audible latency and shown as `clock outputTimestamp+stream` and
   `output stream (+40 ms est.)`. The error of the estimate is a constant offset on that phone only,
   and the offset slider fixes it. Why it is **not** the default: its latency is an estimate, the
   keep-alive route's is measured, and the keep-alive workaround has an independent success report.
   The player link under the graph switches routes so both can be tried on the phone in a minute.
3. **Media Session.** Title = current song, artist "Light show", album "Show Audio", `playbackState`,
   handlers `play` (start listening / recover), `pause` and `stop` (stop listening, like tapping the
   button). The notification appears as soon as the tap starts the element.
4. **Interruptions.** `AudioContext` `statechange` and the element's `pause`/`play` events feed
   `player.stalled`. While stalled the engine reports `suspended`, calls `player.recover()` (rate
   limited: `ctx.resume()`, `element.play()`) and, when it is running again, calls `resync()`:
   measurements are dropped and the **next measurement does one seek** if |error| > 30 ms (no 5 s of
   speed slewing). The latency history is cleared (the output device may have changed). Also on
   `visibilitychange`, `pageshow`, `online`.
5. **Memory.** Only the current track is decoded. When the plugin announces the next file we fetch its
   **compressed** bytes (~4 MB); it is decoded 25 s before the current one ends (two PCM buffers coexist
   for those 25 s, ~180 MB at 4 min stereo 48 kHz) or on demand at the switch (old PCM freed first).
   Previously the next track was decoded the moment it was announced.
6. **Default engine.** Android Chrome (UA has `Android` and `Chrome/`, not Firefox, Opera, Edge,
   Samsung, UC, Miui) -> Web Audio. Everything else -> the `<audio>` element, because Web Audio showed
   no clear advantage there (iOS Safari: `AudioContext` needs the ringer/silent-switch handling and
   WebKit has no keep-alive story we could test). Fallback to the element if the context cannot be
   created or `decodeAudioData` fails twice (out of memory, unsupported codec); network errors only
   retry. A fallback in auto mode is remembered (`phonesync.waFail`); `?engine=auto` clears it,
   `?engine=element|webaudio` is a sticky manual choice.
7. **Diagnostics** (`status.json` -> `/status.html`): output route, context state, page visibility,
   interruptions / recoveries / resyncs, stream estimate.

## Limits we cannot test here
Everything above is tested with a fake clock and fake AudioContext (`test/webaudio-player-test.js`)
and in desktop headless Chrome (`demo/browser-smoke.js`: auto-detect with an Android UA, both routes,
the MediaStream carries the show audio, suspend/recover, decode-failure fallback). No Android with a
real screen-off was available: a real phone is the only proof that the OS keeps the page alive.

## Test on the phone (Bill)
1. Update the add-on (0.4.1), open `http://<HA IP>:8099/` fresh. Default should say "Web Audio – auto".
2. Tap listen with a song playing. A media notification "song / Light show" should appear.
3. Line it up with the radio, **turn the screen off for 2+ minutes**. Sound should continue.
4. Turn the screen on. The graph on the page should re-lock within a few seconds (one small jump,
   no slow drift). Check `/status.html`: "interruptions" and "recovered" counts (0 is fine if Android never
   interrupted), `page visible`.
5. Lock-screen controls: pause stops listening; play (or the button) resumes.
6. If it still stops with the screen off, tap "output direct + keep-alive (switch to media stream)", repeat.
   If sync is a constant 20-60 ms off on the stream route, adjust the offset slider once.

## Song changes while locked
See `docs/18-screen-locked-song-change.md` (0.5.1): timer throttling between songs and what changed.
