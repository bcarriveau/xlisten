# 6. Next steps, blockers and open questions

## Immediate next prototype steps
1. **Install on a real FPP 9.5 box** (`git clone` into `<media>/plugins/fpp-phone-sync`, run `scripts/fpp_install.sh`,
   restart fppd). Confirm the plugin loads (`fppd.log`: "fpp-phone-sync … listening on port 8099") and that
   `/status.json` counts callbacks while a playlist plays with Send MultiSync on.
2. **Real-device timing calibration** on iPhone Safari and Android Chrome against the FPP's own audio output, using the
   click-track songs (`tools/make-test-media.sh`). Measure a sensible `GlobalOffsetMs` default for 9.5 (SDL buffer lead)
   and for 10.x, and check how coarse `currentTime` and seek latency are on each browser.
3. Repeat on FPP 10.x/master (build against `/opt/fpp/src`; check that unload and reinstall work without restarting fppd).
4. Remote-mode test: run the plugin on a second Pi set to Remote and confirm `Received*` callbacks drive phones.
5. Tune the controller from the real-device data (thresholds, rate limits). Consider a Web Audio "precision mode".
6. UX polish: a "join mid-song" splash, a volume hint, a calibration helper (tap along with the clicks to set the offset),
   and error states (file missing on the server → message).

## Blockers and risks (known now)
- **iOS audio unlock.** `play()` must happen inside a user gesture. Handled: the "Tap to listen" button plays a silent
  WAV on the same `<audio>` element, which unlocks later `src` changes. Still to verify: that iOS keeps allowing `src`
  switches between songs while the screen is locked. If not, a single continuous stream per show, or Web Audio with a
  kept-alive context, is the fallback.
- **Screen lock / background.** Audio usually continues, but JS timers are throttled, so corrections pause and the phone
  free-runs on its own clock (about 0.1–3 ms/min of drift). It resyncs when the page becomes visible again. Track
  changes while locked are the open question above. Wake Lock needs HTTPS (see doc 05).
- **9.5 media position leads the speaker** by SDL/ALSA buffering, and steps. Mitigated by smoothing and `GlobalOffsetMs`.
  Needs measuring.
- **Send MultiSync must be on** for a player. Otherwise the plugin gets no `Send*` callbacks. The status page and log
  say so. Could be automated by flipping the setting from the plugin; deliberately left to the user for now.
- **Audio formats.** Phones need mp3/m4a/aac. OGG fails on older iOS. The plugin serves files as-is; no transcoding yet.
- **Video playlist entries** (mp4) are served as audio/mp4. A large video download per phone would be bad. Plan:
  pre-extract audio, or skip with a message.
- **Security.** Port 8099 is open to anyone who can reach the FPP. It only serves the player, music files and the current
  song name and position (read-only). Recommend a separate visitor network (doc 05).
- **Licensing.** Streaming music to the public may need performance rights (ASCAP/BMI/…), the same as FM. Mention it in the README.
- **Not verified in a real fppd** (load, callback rates, thread interaction). The compile-level checks pass against both trees.
