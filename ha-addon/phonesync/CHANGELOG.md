## 0.5.1
Smoother target, calmer playback rate, and song changes with the screen locked. **Only the add-on needs updating; the FPP plugin stays 0.5.0** (nothing in it changed that you use with the add-on).
- **Why the show timeline had ~13.5 ms rms residual** (documented in the FPP 9.5.3 source, confirmed on a real fppd): fppd computes the media position from SDL's queued audio and a 2048-frame buffer, so it reports a 46.44 ms staircase (uniform +-23 ms = 13.4 ms rms). That is FPP's own resolution, not Wi-Fi. The 9.9 s gap with no callbacks is FPP not playing media then (song change / pause), inferred.
- **Server: 30 s line fit** (`--timeline-window-ms`) of the relayed position, with a step detector (a real +25 ms change is followed within about 1.5 s). Simulated: server error vs truth p50/p95 1.1/2.9 ms (3 s fit) -> 0.4/1.2 ms (30 s). Simulated with fppd's 46.44 ms staircase: residual 13.5 ms rms (Bill's real run 13.56), frame-to-frame jump 23 ms rms raw -> 0.04 ms rms sent to phones. Status page shows both.
- **Phone rate hunting (+-0.5 %) reduced**: median -> EMA filter (fades out for big or fast errors), gain schedule (small errors over 12 s, >=12 ms over 3 s), exit deadband 1.5 ms, slew limit 0.3 % for small errors, drift integrator 0.02 -> 0.006. **Simulated** (14 ms rms target jitter, 10 min): rate std 774 -> 233 ppm, max deviation 3526 -> 464 ppm; with outputTimestamp +-10 ms 2002 -> 219 ppm. Cost: audible rms 1.4 -> 2.7 ms (p95 2.7 -> 4.6). Real errors still fixed quickly (+25 ms step back under 8 ms in 4.7 s). iOS profile effectively unchanged.
- **Song change with the screen locked** (best guess, not tested on a real phone): the next song is started by websocket/decode/audio events and a Worker timer instead of only the throttled 1 Hz timer; louder keep-alive tone (-68.7 dBFS; `?ka=0|1`, `?kaLevel=N`); next file decoded right after a song ends; uncached file is fetched and joined mid-song in sync; iOS gets a second looping inaudible element. Simulated with timers throttled to 1/min: 0.1 s (cached) / 3.1 s (uncached) / 5.2 s (slow Wi-Fi) vs waiting for the next throttled tick before.
- Status page: song-change `wakes` and `worker timer` per phone; relay raw/target step lines.
- New tests: `test/rate-hunting-test.js`, `test/screen-lock-test.js`; `relay-jitter-test.js --quant`. Docs: `docs/17`, `docs/18`.

## 0.5.0
Timing from the show Pi no longer depends on how late Wi-Fi delivers it. **Update the FPP plugin too** (both sides must be 0.5.0 for this; either side alone still works as before).
- **Relay protocol v2** (plugin -> add-on): every packet carries the FPP send time, a sequence number, a boot id and a per-song instance id. The add-on syncs its clock to the Pi's (two-way pings, about 2 small packets/s), so it uses *when FPP sent* a position rather than when it arrived, and fits the show timeline over the last 3 s with outlier rejection. Duplicate, out-of-order and stale packets are dropped; packet loss and fppd restarts are counted. An old plugin (or `ForwardProtocol = "1"`) keeps the old arrival-time behaviour. Details: docs/16-psyn-v2.md.
- Status page: new **FPP relay** block: protocol, FPP clock sync (rtt, offset, ±uncertainty, skew), lost/reordered/duplicate/stale packets, and the timeline jitter by arrival time vs by FPP clock.
- Simulated Wi-Fi test (`test/relay-jitter-test.js`: 2-10 ms base delay, 10 % spikes of 50-200 ms, bursts, a 1.2 s hold every 13 s, 1 % loss; **a model, not Bill's network**): server timeline error vs ground truth, 60 s per mode — v1/arrival time: p50 9.4 ms, p95 112 ms, 124 needless re-anchors (each one makes every phone seek), and one late packet from before a seek threw the timeline back 30 s; v2/FPP clock: p50 0.4 ms, p95 7.1 ms, max 13 ms, 0 needless re-anchors. (An earlier run of the same test: v1 p95 167 ms / 130 re-anchors, v2 p95 3.5 ms / 0.)
- Checked in a real FPP 9.5.3 fppd (Docker), installed through the Plugin Manager API from the public pluginInfo.json: v2 negotiated, clock synced, no packet loss on the local link.
- Phones: **clock offset by weighted regression** (offset + clock skew + uncertainty) over the low-round-trip samples instead of the single best one; the 0.4.2 step detection stays. Simulated (rtt 8-60 ms, server clock +150 ppm): offset error p50/p95 0.79/1.83 ms vs 1.43/3.85 ms before. The phone page shows ±uncertainty and skew.
- Phones: **watchdog budget**: at most 3 audible re-anchors per 5 minutes across all reasons; beyond that they are "soft" (state reset, no forced seek) with a doubling backoff. Status page shows budget left / soft count / backoff.
- Docs: the Bluetooth/CarPlay preset in docs/09 had the wrong sign; it is **+220 ms** (a positive offset plays audio earlier, as the "cars are usually late: tap +" hint says).

## 0.4.2
Self-healing: everything a page reload used to reset is now reset by the player itself, and the status page says when it did.
- **Watchdog re-anchor** (the in-page equivalent of a reload: forget learned drift / seek leads / latency history / filters, rebuild the audio schedule with one seek). Fires on: error stuck above 20 ms for 12 s (`stuck-error`), playback rate pinned near its limit for 15 s (`rates-pinned`), error of one sign and >10 ms for 30 s, or 15 s when the learned drift looks implausible (`one-sided`), a server clock step (`clock-step`), the audio context clock disagreeing with the wall clock (`ctx-jump`), a persistent output-latency step (`latency-step`), element stuck seeking 6 s (`seek-stuck`) or loading 20 s (`load-stuck`).
- Clock offset: samples older than 30 s are ignored; a sample the round trip cannot explain triggers fast re-pinging, and three consistent ones are taken as a real step (previously the old lowest-RTT sample kept winning for up to 24 s).
- Seek-only mode after a rate-change stall is now retried (after 10 min, doubling), not latched for the whole session; it is never used on the Web Audio engine, whose schedule cannot stall.
- Every song start re-anchors cleanly (implausible learned drift, over 0.3 %, is dropped). An fppd restart (new epoch) forces one clean seek. The "next track" prefetch now works on every pass through the playlist (it was skipped after the first pass).
- Output latency is re-measured after any idle period (between songs / paused).
- Status page: per-phone "watchdog re-anchors N (reason@seconds into the session)", clock steps, latency steps, context jumps, drift resets; summary line at the top; the phone page shows "self-repairs N".
- New fault-injection test (`test/watchdog-test.js`). Details: docs/15-self-healing.md.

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
