## 0.4.1
- Web Audio now keeps playing with the screen off on Android Chrome: a playing `<audio>` element (an inaudible looping keep-alive file, or optionally the context's MediaStream via `?route=stream`) makes Chrome treat the page as media playback; Media Session metadata + play/pause lock-screen controls.
- Interruptions handled: the player notices a suspended/interrupted AudioContext or a paused element, asks the browser to resume, then fixes the position with one seek (no long speed slew).
- Web Audio is the automatic default on Android Chrome; the standard `<audio>` player is used everywhere else and as a fallback if decoding fails. `?engine=element|webaudio|auto` overrides.
- Lower memory: only the current track is decoded; the next one is fetched as compressed bytes and decoded 25 s before the switch.
- Status page: output route, context state, interruptions/recoveries per phone.
- iPhone/iPad (documented behaviour, not tested on a real device): standard `<audio>` player, `navigator.audioSession.type = "playback"`, `preservesPitch = false`, rare and small rate changes (an iOS profile), and automatic fallback to seek-only holding if rate changes cause audible stalls. The status page flags iOS phones and their engine. Details and sources: docs/14-ios.md.
- Timing ("audio delay fix"): saved separately for each player (the old single value moves to the standard player) and restored on page load. The control is now collapsed behind "Adjust timing", has no drag slider (tap -50/-5/+5/+50), shows e.g. "+120 ms" or "0 ms · default", and has "Reset to 0".

## 0.4.0
- Fix audible drift on Android Chrome: the player now sets `preservesPitch = false`, so speed nudges are plain resampling (exact, linear). With pitch preservation on, Chrome ignored nudges within ~0.1 % and time-stretched larger ones non-linearly, so the sound wandered while the reported error looked fine. Details: docs/12-android-chrome-drift.md.
- Calmer controller: smaller rate limits (0.8 % normal, 3 % after a seek), at most 1 % change per decision, drift learning also inside the deadband.
- Optional Web Audio player (`/?engine=webaudio`, or the link under the sync graph): decodes the track and measures what is at the speaker with `getOutputTimestamp()` / `outputLatency`.
- status.json / status page: per-phone diagnostics (player path, clock path, preservesPitch, output latency, learned drift, last rates, browser).

## 0.3.0
- First add-on release: standalone server (relay from FPP plugin or plain MultiSync), HTTPS/wss via nginx with /ssl certs, HTTP fallback.
