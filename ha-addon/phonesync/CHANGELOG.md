## 0.4.0
- Fix audible drift on Android Chrome: the player now sets `preservesPitch = false`, so speed nudges are plain resampling (exact, linear). With pitch preservation on, Chrome ignored nudges within ~0.1 % and time-stretched larger ones non-linearly, so the sound wandered while the reported error looked fine. Details: docs/12-android-chrome-drift.md.
- Calmer controller: smaller rate limits (0.8 % normal, 3 % after a seek), at most 1 % change per decision, drift learning also inside the deadband.
- Optional Web Audio player (`/?engine=webaudio`, or the link under the sync graph): decodes the track and measures what is at the speaker with `getOutputTimestamp()` / `outputLatency`.
- status.json / status page: per-phone diagnostics (player path, clock path, preservesPitch, output latency, learned drift, last rates, browser).

## 0.3.0
- First add-on release: standalone server (relay from FPP plugin or plain MultiSync), HTTPS/wss via nginx with /ssl certs, HTTP fallback.
