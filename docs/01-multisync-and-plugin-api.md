# 1. FPP MultiSync and the C++ plugin API (research notes)

> **0.6.29 context:** Original API research; current architecture includes PSYN v2 relay and HA standalone server. See [doc 03](03-architecture.md) and [doc 16](16-psyn-v2.md). FPP plugin remains 0.5.0 in the 0.6.29 HA preview.

Sources were read from GitHub at these commits:
- FPP **master** `464d06a9` (2026-12-01)
- FPP **9.5.3** tag `7979a4bb` (2026-02-24). The `v9.5` branch and tags 9.5, 9.5.1 and 9.5.2 also exist.
Line numbers below are for those commits.

## 1.1 MultiSync on the wire (useful for the test harness and debugging)

| Item | Value | Source |
|---|---|---|
| UDP port | **32320** (`FPP_CTRL_PORT`) | `src/MultiSync.h:42` (master), `:23` (9.5) |
| Multicast group | **239.70.80.80** ("239.F.P.P") | `src/MultiSync.cpp:120` (master), `:67` (9.5) |
| Transport | multicast by default. Broadcast and unicast are also available (settings `MultiSyncMulticast`/`MultiSyncBroadcast`/`MultiSyncUnicast` plus a remote list). With nothing configured, master falls back to multicast | `MultiSync.cpp` ~3215–3235 (master) |
| Header | `ControlPkt` (packed): `char fppd[4]="FPPD"`, `uint8 pktType`, `uint16 extraDataLen` (little-endian), 7 bytes | `MultiSync.h:52` |
| Packet types | 0 CMD (deprecated), **1 SYNC**, 2 EVENT (deprecated), 3 BLANK, 4 PING, 5 PLUGIN, 6 FPPCOMMAND | `MultiSync.h:44-50` |
| Sync body | `SyncPkt` (packed, 11 bytes + name): `uint8 pktType` (0 START, 1 STOP, 2 SYNC, 3 OPEN, 4 PREPARE *master only*), `uint8 fileType` (0 seq, 1 media), `uint32 frameNumber`, `float secondsElapsed`, `char filename[]` NUL-terminated. `extraDataLen = 11 + strlen(name)` | `MultiSync.h:62-83` |
| Seq sync rate on the wire | every 4 frames for the first 32, then every 10 frames (2–4 per second) | `MultiSync.cpp:2744-2775` (master) |
| Media sync rate on the wire | when `(int)(seconds*2)` changes, so about every 0.5 s | `MultiSync.cpp:2947-2970` (master), `:1583-1602` (9.5) |
| Remote side | `ProcessSyncPacket()` limits the filename to the media folders, applies the remote's `remoteOffset` setting (`seconds - remoteOffset`), then calls `Open/Start/Stop/SyncSynced{Sequence,Media}` | `MultiSync.cpp:4451+` (master), `:2507+` (9.5) |

## 1.2 MultiSyncPlugin: the hook we use

`class MultiSyncPlugin` is **byte-identical in 9.5.3 and master** (checked with `diff`):
`src/MultiSync.h:184` (9.5) and `:300` (master).

```cpp
class MultiSyncPlugin {
public:
    virtual void SendSeqOpenPacket(const std::string& filename) {}
    virtual void SendSeqSyncStartPacket(const std::string& filename) {}
    virtual void SendSeqSyncStopPacket(const std::string& filename) {}
    virtual void SendSeqSyncPacket(const std::string& filename, int frames, float seconds) {}
    virtual void ShutdownSync(void) {}
    virtual void SendMediaOpenPacket(const std::string& filename) {}
    virtual void SendMediaSyncStartPacket(const std::string& filename) {}
    virtual void SendMediaSyncStopPacket(const std::string& filename) {}
    virtual void SendMediaSyncPacket(const std::string& filename, float seconds) {}
    virtual void SendBlankingDataPacket(void) {}
    virtual void SendPluginData(const std::string& name, const uint8_t* data, int len) {}
    virtual void SendFPPCommandPacket(const std::string& host, const std::string& cmd, const std::vector<std::string>& args) {}
    virtual void ReceivedSeqOpenPacket(const std::string& filename) {}
    virtual void ReceivedSeqSyncStartPacket(const std::string& filename) {}
    virtual void ReceivedSeqSyncStopPacket(const std::string& filename) {}
    virtual void ReceivedSeqSyncPacket(const std::string& filename, int frames, float seconds) {}
    virtual void ReceivedMediaOpenPacket(const std::string& filename) {}
    virtual void ReceivedMediaSyncStartPacket(const std::string& filename) {}
    virtual void ReceivedMediaSyncStopPacket(const std::string& filename) {}
    virtual void ReceivedMediaSyncPacket(const std::string& filename, float seconds) {}
    virtual void ReceivedBlankingDataPacket(void) {}
    virtual void ReceivedPluginData(const std::string& name, const uint8_t* data, int len) {}
    virtual void ReceivedFPPCommandPacket(const std::string& cmd, const std::vector<std::string>& args) {}
};
```

Registration is the same in both: `MultiSync::INSTANCE.addMultiSyncPlugin(p)` and `removeMultiSyncPlugin(p)`
(`MultiSync.h:409-410` master, `:286-287` 9.5). There is also the legacy global `extern MultiSync* multiSync;`.

When the callbacks fire, and what they mean:
- **On a player (`Send*`).** They fire only when the setting **`MultiSyncEnabled`** ("Send MultiSync") is on
  (`MultiSync::Init`, `MultiSync.cpp:544` master / `:230` 9.5). They also fire only while the control socket is open:
  `Send*` returns early if `m_controlSock < 0`. They are called **before** FPP's own wire rate-limiting, so:
  - `SendSeqSyncPacket` fires **every output frame** (20–40 Hz) from the channel output thread
    (`channeloutputthread.cpp:352` master, `:151` 9.5), with `seconds = frame / refreshRate`.
  - `SendMediaSyncPacket` fires on **every media Process() tick**: GStreamer on master (`GStreamerOut.cpp:4968`,
    primary slot only), SDL on 9.5 (`SDLOut.cpp:1251`, only when `mediaSeconds > 0`).
  - 9.5 SDL position is "bytes handed to SDL / rate". It **leads the speaker by the output buffer** and moves in
    buffer-sized steps. FPP 10's GStreamer path reports the position corrected for audio output latency. That is why
    the plugin has a `GlobalOffsetMs` setting.
- **On a remote (`Received*`).** These fire for every received sync packet, about 2 Hz for media and 2–4 Hz for sequences,
  with `remoteOffset` already applied (`SyncSyncedMedia` → `ReceivedMediaSyncPacket`, `MultiSync.cpp:4396-4400`
  master). `ReceivedMediaSyncStartPacket` carries **no position**, which matters for mid-song starts.
- Threads: callbacks run on fppd's output, media or MultiSync threads, so they must be quick and non-blocking.
  On 9.5 the plugin vector is unlocked (`MultiSync.cpp:1683`), so register at startup. Master locks it.

## 1.3 How a C++ plugin is loaded

- fppd `dlopen`s `<media>/plugins/<name>/lib<name>.so` and calls `extern "C" FPPPlugins::Plugin* createPlugin()`
  (`Plugins.cpp:777,862` master; `:495,524` 9.5).
- Build: a root `Makefile` that includes `$(SRCDIR)/makefiles/common/setup.mk` and `makefiles/platform/*.mk` and links
  `-lfpp`. `scripts/fpp_install.sh` runs `make SRCDIR=...`. FPP rebuilds every plugin with a root Makefile when FPP
  itself is upgraded (`compileBinaries()`, documented in master `docs/Plugin_Development.md`).
- Packaging: `pluginInfo.json` (`versions[]` with `minFPPVersion`/`maxFPPVersion`; template in
  FalconChristmas/fpp-plugin-Template `PLUGININFO_FORMAT.md`), `menu.inc`, PHP pages, `scripts/fpp_install.sh`,
  `fpp_uninstall.sh`, plus optional `preStart.sh`/`postStart.sh`/`callbacks`.

## 1.4 Reference plugins

- **fpp-LoRa** (FalconChristmas/fpp-LoRa, `src/FPPLoRa.cpp`). `class LoRaMultiSyncPlugin : public MultiSyncPlugin` is
  owned by `class LoRaFPPPlugin : public FPPPlugins::Plugin, public FPPPlugins::APIProviderPlugin`. It registers with
  `multiSync->addMultiSyncPlugin(plugin)` inside `registerApis()` ("at this point, most of FPP is up and running"),
  only when in player mode. It removes itself in `shutdown()` (API 6) and declares `FPP_PLUGIN_SUPPORTS_UNLOAD()`.
  The Makefile pattern was copied 1:1.
- **fpp-Sync** (github.com/jfrydell/fpp-Sync, a fork of fpp-LoRa, last pushed 2023-12). This is the phone-sync proof of
  concept. `SyncMultiSyncPlugin : MultiSyncPlugin` overrides only the `SendMedia*` callbacks and **POSTs JSON with curl to
  a hardcoded cloud URL** (`fpp.fletchrydell.com`), at most every 0.5 s, estimating latency from curl timings. It registers
  in `registerApis(httpserver::webserver*)`, the pre-FPP-10 signature, so **it does not build on FPP 10**. Its server and
  page are in jfrydell/fpp-media-server (Rust), with manual "Start"/"Resync" buttons. Bugs worth noting:
  `SendMediaSyncStartPacket` calls `SendSeqOpenPacket` by mistake, and it has no remote-mode support.

## 1.5 Other community projects (and their weaknesses)

| Project | Approach | Weak points for our goals |
|---|---|---|
| UndocEng/fpp-listener-sync | Local. Python `websockets` server **polls `/api/fppd/status` (`milliseconds_elapsed`)**, second USB Wi-Fi AP + captive portal, QR/print sign | Polling the REST API is coarse and jittery. Needs FPP 9.x, USB AP adapter and Python deps. Remote mode polls the master |
| LightsOn14th/fpp-plugin-listen-sync | MultiSyncPlugin (`SendMediaSyncPacket`) → local UDP → Python daemon → **cloud relay** (Cloudflare), uploads audio | Cloud plus audio upload: exactly what we avoid. FPP 10+ only |
| ShowPilotFPP/ShowPilot-plugin | `FPPPlugin + MultiSyncPlugin` plus a Node daemon relaying to a self-hosted ShowPilot server | Needs a separate server; FPP 10+ |
| ajacques/sonos-fpp-sync | The opposite direction: drives FPP from Sonos by sending MultiSync packets | 1 s resolution |
| PulseMesh (commercial) | Cloud service | Cloud, subscription |

## 1.6 FPP 10.4+ extras we deliberately do not depend on

master has `FPPPlugins::registerPluginApi()` (`fpphttp.h:272`) and `registerPluginWebSocket()` (`PluginWebSocket.h:69`,
reachable at `ws://<host>/fppdws/plugin?name=...` through Apache, weak-linked, "new in FPP 10.4"). Neither exists on 9.5,
which uses libhttpserver with no plugin WebSockets. See `02-fpp-versions.md` for why we run our own small server instead.
