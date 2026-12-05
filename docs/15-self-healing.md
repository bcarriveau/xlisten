# 15. Self-healing: what a page reload used to fix (0.4.2)

> **0.6.29 context:** Historical watchdog design/test results. Current session-calibration policy is in [doc 20](20-chirp-calibration.md); real extended cellular/route recovery remains a field test.

Bill saw a phone "kinda off" by ear while the page believed it was in sync, and a browser refresh fixed it. The engine
only knows its own estimate of where the audio is, so a wrong estimate is invisible to it; only a reset clears it. This
release audits every piece of per-session state and gives each a way to heal without a reload.

## Likely causes found
Labels: **code** = I can see it in the code (certain it exists); **inferred** = plausible on Bill's phone but not observed.
Which one hit Bill is unknown: the status page now records it (see "What to look at").

| # | State | Problem (0.4.1) | Evidence |
|---|---|---|---|
| 1 | `rateUnsafe` (seek-only mode after a "rate change stalled the audio" detection) | Latched for the whole session. In that mode the error is only held within about 40 ms (audible). The detector reads the audio clock; on Web Audio that clock includes the output-latency estimate, so a latency estimate step within 2.5 s of a rate change looks like a stall. A Web Audio schedule cannot stall on a rate change at all. | code; the trigger on Bill's phone is inferred |
| 2 | Clock offset (`ClockSync`) | Lowest-RTT sample of the last 12 wins, with no age limit and no step detection. After a step of the offset (the phone's `performance.now()` pausing during sleep is one possible cause, fppd restart another) the old sample kept winning for up to 24 s (longer if pings were throttled in the background). | code; cause of a step inferred |
| 3 | Output latency (Web Audio) | Median of the last 15 reads, never reset after idle; a persistent step (route change, timestamp path switching between `getOutputTimestamp` and `outputLatency`) moved the audible position by up to the step and was left to slow rate nudges. The seek at a song start used whatever estimate was current. | code; occurrence inferred |
| 4 | Learned drift, seek leads | Kept across songs and re-syncs. A wrong value (bounded at 1 %) leaves a one-sided error of up to about 15 ms for about a minute before the slow integrator removes it. | code, measured in the new test (27 to 40 s without the watchdog) |
| 5 | Next-track prefetch | The "already prefetched" set was never cleared, so on the second pass through a playlist the next track was not prefetched; it then loaded and decoded late. (Late start, not offset, but stale state all the same.) | code, reproduced in the new test |
| 6 | Element engine | `seeking` stuck true or no metadata after a network stall: the tick returned early forever. | code |
| 7 | fppd restart / epoch change | Only cleared the error filter; the next correction was a slow rate slew. | code |

Not detectable from the page: the browser reporting a wrong *constant* output latency (the engine then believes it is
in sync). The status page shows the reported latency, so a phone that is consistently early or late by a fixed amount
can still be spotted and adjusted with Adjust timing.

## What changed
**Re-anchor** (`_reanchor` in `sync-engine.js`): drop learned drift, seek leads, error filters, latency history and the
rate-change watch, then do one seek on the next measurement whatever its size (the audio schedule is rebuilt by that seek).
Each reason re-anchors at most once per 10 s. Triggers (all thresholds are `DEFAULTS`, assumptions rather than measured values):

| Reason | Condition |
|---|---|
| `stuck-error` | median error above 20 ms for 12 s with no seek (iOS/seek-only: above 60 ms for 30 s) |
| `rates-pinned` | `playbackRate` at 1 ± 0.75 % or beyond for 15 s |
| `one-sided` | error above 10 ms and the same sign for 30 s (15 s if the learned drift is above 0.2 %) |
| `clock-step` | 3 consecutive clock samples that the round trip cannot explain (off by more than 10 ms + rtt/2 + rtt_best/2) and agree with each other; the first inconsistent sample triggers fast re-pinging |
| `ctx-jump` | AudioContext time and `performance.now()` disagree by more than max(80 ms, 3 base latencies) over 0.6 s or more while running |
| `latency-step` | measured output latency moved by more than 30 ms for 3 reads in a row (the old history is dropped) |
| `seek-stuck`, `load-stuck` | element seeking for 6 s / no metadata for 20 s: the source is loaded again |

Always on: every song start is a clean anchor (errors, rate watch, windows reset; learned drift above 0.3 % dropped),
latency is re-measured after any idle period, clock samples older than 30 s are ignored, an epoch change forces one
seek, seek-only mode is retried after 10 minutes (doubling per strike, up to 8x), and the stall detector is off for Web Audio.

## What to look at on `/status.html`
Each phone card has "watchdog re-anchors N (reason@seconds into the session, newest first)", plus clock steps, latency
steps, context jumps and drift resets; the top of the page lists phones that repaired themselves.
- Zero everywhere: whatever Bill heard was not one of the things this release can detect; look at `audible lag`,
  `rate changes`, `stalled-by-rate-change`/`(seek-only)`, and the clock (`rtt`) on that card.
- `clock-step`: the phone's clock or the server's moved (sleep, restart).
- `latency-step` repeated: the audio route flaps (Bluetooth, device switching); compare `audible lag` over time.
- `ctx-jump`: the browser's audio clock is unreliable on that phone.
- `one-sided` / `rates-pinned` repeated: a bias the loop cannot remove; send the card.
Repeated re-anchors are audible as a small jump with a 6 ms crossfade, so they should be rare in normal use.

## Tests
`node test/watchdog-test.js` (fake clock, no sockets) injects each fault on a Web Audio phone and measures the *audible*
error from the fake context's ground truth. Results are printed with and without the watchdog; the healthy 4-minute
baseline must not fire anything, and neither may a Wi-Fi spike (slow asymmetric round trips). Also covered: seek-only
retry, stuck seeking/loading, prefetch on the second pass, drift dropped at a song start, epoch resync.
Fake-clock results only: nothing here has run on a real phone.

## 0.5.0: global budget
Each reason still has its own 10 s cooldown, and on top of that there is now a budget across **all** reasons:
at most 3 audible re-anchors (forced seeks) per rolling 5 minutes. Beyond that a re-anchor is "soft": the
learned state is reset but the player does not force a seek, and the next audible one waits a backoff that
doubles (30 s, 60 s, ..., 10 min); a quiet 5 minutes resets it. Reloads (`load-stuck`, `seek-stuck`) are not
limited (without them there is no audio). Diagnostics: `wdSuppressed`, `wdBudgetLeft`, `wdBackoffS`; soft ones
appear in `wdWhy` as `reason(soft)`. Test: case 9 in `test/watchdog-test.js`.
