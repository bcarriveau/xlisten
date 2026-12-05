# 6. Current next steps, blockers and open questions — 0.6.29

The live release checklist is [doc 22](22-release-validation.md); the following original roadmap is retained for historical context.

Priorities: real iPhone/Safari and CarPlay, wireless Android Auto, sustained cellular/locked-screen playback, repeat and changed-file playlist imports, full HA packaging checks, and verification of the restricted WAN listener. Keep FPP-only mode supported. Automatic FPP discovery, scheduled importer and relay auto-configuration are not implemented. Avoid assuming browser latency readings identify a physical audio route. License and public audio access remain operator responsibilities.

## Historical roadmap


## Immediate next prototype steps
0. **v0.3 (Home Assistant add-on) on Bill's hardware:**
   - Install `phonesync/` on the HA Pi as a local add-on. It builds there for aarch64/armv7; only amd64 was
     built here.
   - Copy the music to `/media/phonesync`.
   - On the Pi, set `ForwardTo` = `<HA-IP>:32399` and `ServeLocally` = off.
   - Get a DuckDNS or Let's Encrypt DNS-01 certificate, set `ssl: true`, and add the UniFi local DNS record (doc 08).
   - Check `https://<name>:8443/status.json` shows `"input":{"active":"relay"}` during a song.
0b. **Auto-calibration**, built from `docs/09-auto-calibration-plan.md`:
   - Guided manual first, then mic Method A.
   - Run the `calib-test.html` device matrix (iPhone, Android, AirPods, CarPlay) before trusting it on BT and CarPlay.
1. **Install on Bill's Pi 4 (FPP 9.5)** (`git clone` into `<media>/plugins/fpp-phone-sync`, run `scripts/fpp_install.sh`,
   restart fppd). A real fppd 9.5.3 Docker demo already does this on x86 (`demo/`); this step is the show player.
   Confirm `fppd.log` has "fpp-phone-sync … listening on port 8099" and `/status.json` counts media callbacks (~100/s).
2. **UniFi guest network** on the UDM Pro, following `docs/07-unifi-guest-setup.md` (Option A preferred), then the
   ~30 min phone test plan in that doc.
3. **Real-device timing calibration** on iPhone Safari and Android Chrome against the FPP's own audio output, using the
   click-track songs (`tools/make-test-media.sh`). Measure a sensible `GlobalOffsetMs` default for 9.5 (SDL buffer lead)
   and for 10.x, and check how coarse `currentTime` and seek latency are on each browser.
4. Repeat on FPP 10.x/master (build against `/opt/fpp/src`; check that unload and reinstall work without restarting fppd).
5. Remote-mode test: run the plugin on a second Pi set to Remote and confirm `Received*` callbacks drive phones.
6. Tune the controller from the real-device data (thresholds, rate limits). Consider a Web Audio "precision mode".
7. UX polish: a "join mid-song" splash, a volume hint, a calibration helper (tap along with the clicks to set the offset),
   and error states (file missing on the server → message).

## Blockers and risks (known now)
- **iOS audio unlock.** `play()` must happen inside a user gesture. Handled: the "Tap to listen" button plays a silent
  WAV on the same `<audio>` element, which unlocks later `src` changes. Still to verify: that iOS keeps allowing `src`
  switches between songs while the screen is locked. If not, a single continuous stream per show, or Web Audio with a
  kept-alive context, is the fallback.
- **Screen lock / background.** Audio usually continues, but JS timers are throttled, so corrections pause and the phone
  free-runs on its own clock (about 0.1–3 ms/min of drift). It resyncs when the page becomes visible again. Track
  changes while locked are the open question above. Wake Lock needs HTTPS (see doc 05).
- **9.5 media position is stair-stepped** in ~46.4 ms increments (one SDL/ALSA period at 44.1 kHz). Confirmed in the
  Docker demo. The plugin smooths the steps; `GlobalOffsetMs` is still the knob for any constant lead vs the speakers
  on a real Pi (the Docker demo has no real sound card, so that lead was not measured against a speaker).
- **Send MultiSync must be on** for a player. Otherwise the plugin gets no `Send*` callbacks. The status page and log
  say so. Could be automated by flipping the setting from the plugin; deliberately left to the user for now.
- **Audio formats.** Phones need mp3/m4a/aac. OGG fails on older iOS. The plugin serves files as-is; no transcoding yet.
- **Video playlist entries** (mp4) are served as audio/mp4. A large video download per phone would be bad. Plan:
  pre-extract audio, or skip with a message.
- **HA add-on unknowns.**
  - Supervisor builds for aarch64/armv7 are untested.
  - Host networking means the ports must not clash with other add-ons.
  - Relay packets use plain UDP (lost packets are harmless, since the next one comes 20 ms later).
  - The plain-MultiSync fallback is coarse (~2 updates/s).
- **Security.** Port 8099 is open to anyone who can reach the FPP (plugin-only setup). It only serves the player, music files and the current
  song name and position (read-only). Recommend a separate visitor network (doc 05).
- **Licensing.** Streaming music to the public may need performance rights (ASCAP/BMI/…), the same as FM. Mention it in the README.
- **Verified in a real fppd 9.5.3** (Docker, x86, dummy ALSA). Media callbacks arrive at ~99/s (10.1 ms gaps). 150 extra
  WebSocket clients plus a simultaneous mp3 download each did not drop connections; fppd CPU stayed around 3% (max 12%).
  Still unverified: a real Pi 4 under a show load, UniFi guest isolation, and physical iOS/Android phones (especially
  track changes with the screen locked).
