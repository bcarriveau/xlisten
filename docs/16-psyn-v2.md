# 16. Relay protocol v2 and FPP clock sync (0.5.0)

> **0.6.29 context:** PSYN v2 remains the FPP-to-HA LAN timing protocol in the current preview. The optional cellular listener transports browser HTTP/WSS, not PSYN; never forward the relay UDP port on WAN. See [doc 21](21-cellular-access.md).

## Why
The show Pi sends its timing to the Home Assistant add-on over Wi-Fi (`ForwardTo`, UDP 32399, ~50 packets/s).
Up to 0.4.x the server time-stamped each packet **when it arrived**. Wi-Fi delay is not constant: 2 ms most of
the time, 50-200 ms spikes, and power-save holds of over a second (Bill's status page showed a 1249 ms gap),
after which the held packets arrive all at once. Every one of those delays went straight into the show timeline,
and any error above 150 ms made the server re-anchor (new epoch), so every phone did a forced seek.

## What v2 adds (plugin -> server, 48-byte header, backward compatible)
`PSYN`, ver=2, kind, flags, position (f64 s), frame, **sequence number**, **boot id** (random per fppd start),
**instance id** (per media/sequence open), **source id** (hash of the FPP host name), **FPP send time**
(monotonic ms) and playback rate (always 1.0: FPP's callbacks carry no rate), then the file name.

Two new kinds: `ClockPing` (server -> plugin) and `ClockPong` (plugin -> server, echoes the ping and adds
the plugin's receive time t2; the pong is sent at t3, the moment it leaves). The plugin answers pings on a
separate thread so the answer is immediate.

**Compatibility.** The plugin sends v1 until a server has pinged it in the last 30 s; an old (0.4.x) server never
pings, so it keeps getting v1. A new server reads both. `ForwardProtocol = "1"` in the plugin settings forces v1.

## Server side (`src/RelayIn.h`)
- **Clock sync** (`FppClock`): ping every 100 ms until 20 samples, then every 500 ms. Offset and round trip as in
  NTP; weighted least squares over the low-RTT samples (weights 1/(1+rtt-min)^2), skew only after 20 s of data
  (a fit above 500 ppm is treated as implausible: offset only), uncertainty = minRTT/2 + rms residual. Synced when >= 5 samples and uncertainty < 25 ms.
  Three consistent outliers = the plugin's clock stepped (re-learn).
- **Packets**: by sequence number, duplicates and older (reordered) packets are dropped (a delayed old
  "stop" can no longer stop the next song); gaps are counted as lost; a new boot id = fppd restarted (counted,
  state reset); a sync packet older than 2 s when it arrives is stale.
- **Timeline**: robust line fit (3 x MAD outlier rejection) of position against the packet's FPP send time
  mapped to server time, over the last 3 s of the current instance; the server anchors to the fit's value at
  "now" (no extra smoothing). If the clock is not synced (old plugin, or pings blocked) it uses arrival time
  exactly as before.
- **status.json** `relay`: proto, v1/v2 packet counts, lost, reordered, duplicates, stale, fppRestarts, the FPP
  clock (rtt, offset, uncertainty, skew, steps) and the timeline residual jitter of both methods ("by arrival time"
  vs "by FPP clock", rms and p95 of out-of-sample residuals). `/status.html` shows the same under "FPP relay".

## Measured (simulated)
`node test/relay-jitter-test.js` runs the real plugin (harness/fpp-sim) and the real server with a UDP proxy
between them that models Wi-Fi: 2-10 ms base delay, 10 % of packets +50-200 ms, a 400 ms bufferbloat burst every
7 s, a 1.2 s hold every 13 s, 1 % loss, both directions. It compares the server's timeline with the simulator's
ground truth. See the CHANGELOG for the numbers of the 0.5.0 run. This is a model of a bad Wi-Fi link, not a
measurement on Bill's network; the real numbers will show up on `/status.html` ("timeline jitter by arrival time
-> by FPP clock").

## Phone side in 0.5.0 (same idea, different link)
- Clock offset: weighted regression (offset + skew + uncertainty) over the low-RTT samples instead of the single
  lowest-RTT sample; the 0.4.2 step detection is kept and now compares against the predicted offset.
- Watchdog budget: at most 3 audible re-anchors per 5 minutes across all reasons; more are "soft" (learned state
  reset, no forced seek) with a backoff that doubles (30 s, 60 s, ... 10 min) and is forgiven after a quiet window.
  Reloads (stuck loading/seeking) are not limited. Shown per phone on the status page.
