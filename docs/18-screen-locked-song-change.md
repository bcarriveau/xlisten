# 18. Song changes with the screen locked (0.5.1)

> **0.6.29 context:** Historical screen-lock design and evidence. Physical locked-screen playback and track transitions over cellular, plus iOS, remain open. See [doc 22](22-release-validation.md).

Bill, 0.5.0: screen off kept playing, but when the song changed the phone only restarted after he unlocked it.

## What is documented, what is inferred

Documented browser behaviour: a hidden page's timers are throttled (once per second), and Chrome applies *intensive
throttling* (once per minute) to a page that has been hidden for a while and is not audibly playing. Between two songs the
page is silent, so it is exactly that case. Media sessions and an audible `<audio>` element keep the page alive; silence
that is below Chrome's detection threshold does not count as audible.

**Inferred (not measured on Bill's phone):** 0.5.0's player loaded the next song from its 1 Hz `setInterval` tick. During
the gap it was throttled to once per minute, so the next song waited for a tick; unlocking un-throttles the page. The
0.4.1 keep-alive tone was +-1 LSB (about -90 dBFS) and probably counted as silence.

## What 0.5.1 does (best guess, needs a real-phone check)

1. **Event-driven wake.** The websocket `state` message, decode completion and `<audio>` events call the same tick
   immediately. Websocket messages and fetch/decode callbacks are not subject to the timer throttle.
2. **Worker timer.** The 1 Hz tick is driven by a Web Worker (`new Worker(blob)`), which is not throttled like page timers;
   falls back to `setInterval` if workers are unavailable. Diagnostics: `worker` and `wakes` on status.html.
3. **Louder keep-alive.** The keep-alive loop is now a tone at about -68.7 dBFS (level 12), above the level at which Chrome is believed to treat audio as silent (about -72 dBFS; from memory of Chromium's
   behaviour, not tested here), not -90. Knobs: `?ka=0` (off), `?ka=1`, `?kaLevel=N` (sample amplitude, 1..40). Risk: a quiet hiss on a
   very quiet phone path. If anyone hears it, lower the level.
4. **Prefetch + decode right after a song ends.** Between songs the next file is decoded immediately (previously 25 s
   before the end). The server's "next file" announcement is used; if there was none, the file is fetched when the new
   state arrives and the player seeks into the song (**join mid-song in sync**).
5. **Start on the AudioContext clock.** Web Audio schedules the start at `ctx.currentTime + lead`, so the start does not
   depend on a timer firing at the right moment.
6. **iOS (element engine), best guess, untested on a real device.** A second looping inaudible `<audio>` element plus
   `mediaSession` "playing" state and the existing 3-pause safety net keep the page alive between songs.

## Test

`test/screen-lock-test.js` (**simulated**: fake clock, timers throttled to one tick per 60 s, three cases). Seconds from
FPP starting song B until the phone is audibly within 20 ms:

| Case | 0.5.0 | 0.5.1 |
|---|---|---|
| announced 7 s ahead, cached | waits for the next throttled tick (up to 60 s in this model) | 0.1 s |
| not announced, not cached (3 s download+decode) | same | 3.1 s |
| announced 1 s before start, slow Wi-Fi (6 s download) | same | 5.2 s |

The 60 s throttle is a model of documented behaviour, not a measurement.
