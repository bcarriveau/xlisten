# 3. Architecture

> **Current architecture (0.6.29):** the diagram and numbered decisions below record the original plugin-only design. Today the FPP plugin can forward timing (PSYN v2 UDP 32399) to the HA/standalone server, which accepts ordinary MultiSync as fallback. Android Chrome defaults to Web Audio; iPhone defaults to the standard element. HTTPS is terminated by nginx; local port 8443 is distinct from optional restricted public 8444. The separate HA-admin ingress on 8098 imports selected audio via FPP's LAN API. Vehicle timing is session-only. See [HA setup](../phonesync/DOCS.md), [cellular](21-cellular-access.md) and [calibration](20-chirp-calibration.md).

```
 FPP (player or remote)                                    Visitor phones (browser, no app)
 ┌───────────────────────────── fppd ───────────────────┐   ┌──────────────────────────────┐
 │ media/output threads ──MultiSyncPlugin callbacks──┐   │   │ index.html + sync-engine.js  │
 │  (Send* on player, Received* on remote)            ▼  │   │  ClockSync (NTP-style ping)  │
 │                                    SyncCore (anchor)  │   │  controller: rate nudge/seek │
 │                                         │ JSON        │   │  <audio> + offset slider     │
 │            MiniServer thread (port 8099) ◄┘            │◄──┤ ws://fpp:8099/ws             │
 │   /ws  /audio/<file> (Range)  /index.html  /status.json│   │ GET /audio/song.mp3 (206)    │
 └────────────────────────────────────────────────────────┘   └──────────────────────────────┘
        reads <media>/music  (the files FPP already plays; nothing uploaded anywhere)
```

## Decisions

1. **In-process MultiSyncPlugin** (as agreed). Callbacks arrive at frame or tick rate with no network hop, and the
   same plugin works on a player (`Send*`) and on a remote (`Received*`). A remote is a good place to put the
   phone server, e.g. a Pi near the street. There is no UDP listener in the product; the UDP code in `harness/` is test-only.
2. **SyncCore turns callbacks into a timeline anchor** `{file, playing, pos, at}` on fppd's monotonic clock.
   - Jumps over 150 ms (seek, new file, restart) trigger a hard re-anchor and bump `epoch`, sent immediately.
   - Smaller deviations go through a first-order filter (α = 0.1). This cancels callback timing jitter and 9.5's quantized SDL position.
   - A heartbeat is sent at most every 250 ms, piggy-backed on callbacks, so the plugin needs no timer thread.
     `cb` (time of last callback) lets phones tell "show paused" from "network blip".
   - Media callbacks are authoritative. Sequence callbacks are used only if no media callback arrived in the last 1.5 s
     (sequence-only playlists), with audio resolved by basename (`song.fseq` → `music/song.mp3`) and a half-frame correction.
   - `mediaStart` does not anchor, because on a remote it carries no position. The first sync callback anchors.
3. **Own HTTP+WebSocket server (MiniServer)**, about 600 lines with no deps and one poll() thread.
   - Why: it is the only transport common to FPP 9.5 (no plugin WebSockets) and 10.x. It also keeps visitors off FPP's
     admin UI, so a visitor network can be firewalled to one port. And it is independent of Apache auth if the user has
     set a UI password.
   - Features: Range/206 for audio (iOS needs it), keep-alive, TCP_NODELAY, cross-thread `broadcastWs()` via a wake pipe,
     server pings every 15 s, idle and slow-consumer eviction, a 600-connection cap, path traversal and dotfile blocking.
   - Tested: 300 concurrent WS clients plus 20 parallel full downloads on loopback.
4. **Clock sync on the phone.** Ping/pong every 250 ms ×10, then every 2 s. The phone keeps 12 samples and uses the
   minimum-RTT sample's offset (`((s-c0)+(r-c1))/2`). The server clock is steady (immune to NTP steps on an RTC-less Pi).
5. **Playback controller** (`www/sync-engine.js`, the same file the Node test runs), every 200 ms:
   `target = pos + (now+offset-at)/1000 + userOffset + globalOffset`, `err = audio.currentTime - target`, median of 5 samples.
   - Above 250 ms: **seek**, aiming ahead by a *learned* seek-latency lead, with a 1.5 s cooldown.
   - Between 8 ms and 250 ms: **playbackRate** = 1 + drift + clamp(-err/1.5 s), limited to ±2 % (±5 % when err > 40 ms).
     The rate is decided once per full sample window at the current rate, which avoids overshoot.
   - A slow integrator learns the phone's clock drift (±1000 ppm), from small errors only.
   - Hysteresis: nudging starts above 4 ms and stops below 1 ms; a slow integrator learns the drift. `preservesPitch` is OFF (plain resampling) since 0.4.0: see docs/12-android-chrome-drift.md.
   - Show paused (connected, no callback for 1.2 s): pause. Disconnected: keep free-running for up to 15 s, then pause.
     The phone reconnects with backoff from 0.5 s to 5 s and keeps its clock samples across reconnects.
6. **HTMLAudioElement rather than Web Audio.** It streams instead of decoding the whole song into RAM, keeps playing with
   the screen locked on iOS/Android once started, and supports a lock-screen title via Media Session. The cost is a
   coarser `currentTime` and slower seeks than an `AudioBufferSourceNode`. The engine is isolated, so a Web Audio backend
   can be added later as an option for "precision mode".
7. **Offsets.** A per-phone slider (−300…+1000 ms, stored in localStorage) for Bluetooth, CarPlay or FM-like delay,
   plus a show-wide `GlobalOffsetMs` plugin setting (for 9.5's SDL lead, or to match the street speakers or FM transmitter).

## WebSocket protocol (v1, JSON text frames)

server → phone:
- `{"t":"hello","proto":1,"version":"0.2.0","audioBase":"audio/","globalOffsetMs":0,"s":<srv ms>}`
- `{"t":"state","seq":n,"epoch":e,"file":"song.mp3","src":"media|seq","playing":true,"pos":12.3456,"at":<srv ms>,"cb":<srv ms>,"s":<srv ms>,"rate":1}`
  is sent on connect, on every epoch change, and at least every 250 ms while playing.
- `{"t":"prepare","file":"next.mp3","s":...}` on Media Open (reserved for prefetch).
- `{"t":"pong","id":n,"c":<client ms>,"s":<srv recv ms>,"r":<srv reply ms>}`

phone → server: `{"t":"ping","id":n,"c":<client ms>}`, `{"t":"state?"}`

## Tradeoffs and alternatives considered

- Using FPP's `registerPluginWebSocket` on 10.4+ (`ws://fpp/fppdws/plugin?...` on port 80) would avoid a second port
  but rules out 9.5 and 10.0–10.3. It could be added later as an optional extra transport.
- Raw UDP MultiSync listener daemon (no fppd plugin): survives fppd crashes and needs no compile, but sees only
  2 Hz packets, needs MultiSync sending configured anyway, and was not the agreed design.
- Polling `/api/fppd/status` (fpp-listener-sync): simplest, but coarse and jittery.
- Streaming the live mixed audio (Icecast/WebRTC) would sync automatically but adds 1–3 s of latency and CPU encode load,
  and is fragile on Wi-Fi. Per-phone playback of local files is the better fit for a light show.
