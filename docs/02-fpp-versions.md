# 2. Supporting FPP 9.5 and newer (10.x / master)

> **0.6.29 context:** Historical compatibility notes. Current preview retains FPP 9.5+ and 10+ plugin support; the FPP plugin version is still 0.5.0 and HA/server is 0.6.29. Physical 10.x verification remains separate from historical build checks.

FPP 9.5 is the minimum. One source tree builds on both because `fpp_install.sh` compiles against the FPP it is installed
on (`/opt/fpp/src`), and FPP recompiles plugins when FPP is upgraded.

| Area | FPP 9.5.x | FPP 10.x / master | How the plugin handles it |
|---|---|---|---|
| `MultiSyncPlugin` virtuals | identical | identical | Used as-is. All 16 overrides compile on both |
| `addMultiSyncPlugin` / `removeMultiSyncPlugin` | yes (unlocked vector) | yes (mutex) | Register in `registerApis()` (startup), like fpp-LoRa |
| `APIProviderPlugin::registerApis` | `registerApis(httpserver::webserver*)` | `registerApis()` | `#if FPP_PLUGIN_API_VERSION >= 6` picks the override |
| `Plugin::shutdown()` | missing; plugin torn down at fppd exit | `std::function<bool()> shutdown()` | API ≥ 6: stop in `shutdown()`. Always: stop in the destructor (idempotent) |
| `FPP_PLUGIN_API_VERSION` | not defined | 6 (`Plugin.h:87`) | This is the feature test macro |
| Unload / hot install | not supported (restart fppd) | `FPP_PLUGIN_SUPPORTS_UNLOAD()` | Declared only for API ≥ 6. `fpp_install.sh` sets `restartFlag` on 9.x |
| Web stack | libhttpserver (PCH includes `<httpserver.hpp>`) | drogon. `registerPluginApi` and (10.4+) `registerPluginWebSocket` | **Not used.** The plugin runs its own HTTP+WebSocket server (`MiniServer`, no deps) on port 8099, so the same code path runs everywhere |
| Headers | `MultiSync.h` relies on the PCH for `<string>`/`<vector>`/Json | self-contained | We don't include `fpp-pch.h` (it pulls libhttpserver on 9.5). We include std headers and jsoncpp first |
| Media position source | SDL (`SDLOut.cpp`): bytes handed to SDL. Leads the DAC by the buffer and is quantized | GStreamer, latency-corrected | Smoothing filter in `SyncCore`, plus a `GlobalOffsetMs` setting |
| `SYNC_PKT_PREPARE` (4) | no | yes | Not exposed to plugins on either; not needed |
| Plugin ABI checks | none | API version, logger-layout fingerprints | Automatic when built against master headers (`fpp_plugin_api_version` is exported) |

Build verification (on this box, Debian 13 / g++ 14, with headers only because libfpp.so isn't built):
- `make SRCDIR=<fpp-9.5.3>/src src/*.o` → OK. The `.so` exports `createPlugin` only (9.x shape).
- `make SRCDIR=<fpp-master>/src src/*.o` → OK. Exports `createPlugin`, `fpp_plugin_api_version`, `fpp_plugin_supports_unload`.
- Undefined symbols for both: exactly `MultiSync::INSTANCE`, `add/removeMultiSyncPlugin`, `FPPPlugins::Plugin` ctor/dtor/typeinfo,
  `getFPPmode`, `getFPPmodeStr`, `getFPPMediaDir`, `_LogWrite`, `FPPLogger::INSTANCE`. All are exported by libfpp on both versions.
- The harness builds both shapes (`fpp-sim`, `fpp-sim-9`) and the end-to-end test passes on both.

Not yet verified: a real `make` on FPP 9.5's own OS image (Debian 12 / g++ 12, which uses `-std=gnu++23` via setup.mk;
our code is plain C++17) and loading inside a real fppd.
