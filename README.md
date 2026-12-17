# xListen (FPP Phone Sync)

Listen to the audio of a Falcon Player (FPP) light show on your phone, synchronized with the lights. Visitors scan a QR code and listen in their browser — no app, account or subscription.

## What you get

- FM radio, phone speaker and car audio / Bluetooth visitor choices.
- Android Chrome Quick Auto-sync for car audio; manual adjustment when needed.
- iPhone/iPad Safari output modes, manual timing confirmation and next-song preloading.
- Home Assistant setup UI for importing playlists, checking the FPP connection and managing optional show-start codes.
- Local Wi-Fi by default; optional restricted HTTPS cellular access.

**Stable 0.7.14** · FPP 9.5+ · FPP plugin 0.5.0. Install the FPP plugin first. Real-device compatibility varies; see [release validation](docs/22-release-validation.md).

## Start here

| Goal | Guide |
|---|---|
| Set up a show | [Home Assistant installation and setup](phonesync/DOCS.md) |
| Listen to a show | [Visitor quick guide](docs/visitor-guide.md) |
| Configure trusted HTTPS and guest Wi-Fi | [HTTPS / DNS guide](docs/19-https-duckdns-and-guest-dns.md) |
| Enable cellular listening | [Cellular access](docs/21-cellular-access.md) |
| Development and troubleshooting | [Technical documentation](docs/developer-guide.md) |

## See xListen in action

Actual packaged interface rendered in Chromium with simulated example data, not physical-device test results.

### Easy listening for visitors

| Welcome | FM radio | Android Quick Auto-sync |
|---|---|---|
| <img src="docs/images/current/visitor-welcome.png" width="230" alt="Welcome screen"> | <img src="docs/images/current/visitor-fm.png" width="230" alt="FM frequency and show status"> | <img src="docs/images/current/android-quick-autosync.png" width="230" alt="Android Quick Auto-sync prompt"> |

| Android phone speaker | iPhone car audio | Safari recommendation |
|---|---|---|
| <img src="docs/images/current/android-phone.png" width="230" alt="Android phone speaker"> | <img src="docs/images/current/iphone-car-controls.png" width="230" alt="iPhone output selection and timing"> | <img src="docs/images/current/iphone-safari-recommendation.png" width="230" alt="Safari recommendation"> |

### Let visitors start your show — on your terms

Enable optional visitor show start in Home Assistant, select an FPP playlist or command preset, and generate individual guest access codes with a selectable expiration (1 hour, 8 hours by default, 24 hours, 7 days, 30 days, or never). Codes can be revoked separately; permanent codes survive add-on restarts. The server allows starts only when FPP is idle or running the explicitly configured static playlist; a cooldown helps prevent repeated requests. Code protection is on by default when the feature is enabled.

| Visitor code entry | Owner access-code management |
|---|---|
| <img src="docs/images/current/visitor-start-code.png" width="280" alt="Visitor enters access code to start show"> | <img src="docs/images/current/admin-visitor-codes.png" width="460" alt="Owner generates and revokes individual visitor codes"> |

### Home Assistant administration

Open **xListen setup** in the HA sidebar. Load playlists directly from FPP, select what you need, and import their music while the show is idle. Existing manually added music is preserved. See the import results and check timing relay reception without leaving the setup page.

| Select playlists | Music import results |
|---|---|
| <img src="docs/images/current/admin-playlists.png" width="450" alt="FPP playlist selection"> | <img src="docs/images/current/admin-import-complete.png" width="450" alt="Music import results"> |

<img src="docs/images/current/admin-fpp-connection.png" width="700" alt="Live FPP connection panel">

[Full screenshot gallery — all 15 images displayed inline](docs/images/README.md) · [Home Assistant setup guide](phonesync/DOCS.md)

## How it works

FPP sends timing, not music, to xListen on Home Assistant (UDP 32399 by default). HA serves audio and the player to visitors. A small show can also run directly from the FPP plugin. Use the QR sign from the listener server's `/qr.html` page on your local network.

## Install the Home Assistant app from this repository
Install the FPP plugin first (instructions below). The normal repository URL follows master. Stop a development add-on before starting the stable copy (ports conflict); preserve `/media/phonesync`.

1. **Settings → Apps → Install app** (older HA: *Add-ons → Add-on Store*) **→ ⋮ → Repositories**.
2. Add `https://github.com/bcarriveau/xlisten` and close the dialog; reload the page.
3. Open **FPP Phone Sync - Stable** → **Install** (it builds on your box) → set the options
   (`ssl: true`, `domain: yourname.duckdns.org`; see `docs/19-https-duckdns-and-guest-dns.md`) → **Start**.
4. **Updates arrive through HA's own Update button** (⋮ → Check for updates to look now), like FPP's Plugin Manager does for
   the plugin. The music stays in `/media/phonesync`. Moving from a local copy in `/addons/phonesync`: see docs/19.
5. Open the app's **Web UI (xListen setup)**, enter the FPP LAN IPv4, Load playlists, select playlists and Import while FPP is idle. Existing manual music is preserved.

## Two ways to run it
| Setup | Who serves phones | When |
|---|---|---|
| **FPP + Home Assistant add-on** (recommended when the show Pi is on Wi-Fi) | `phonesync/` (a Home Assistant add-on repository) on a wired HA box: player, audio, WebSocket, **HTTPS/wss** | The plugin on the show Pi only forwards timing (`ForwardTo`, ~5 KB/s) |
| **Plugin only** | The plugin on the FPP itself (port 8099) | Wired FPP, small crowds, quick start |

Add-on setup, HTTPS (Let's Encrypt/DuckDNS via DNS-01) and name-based guest access are in
[HA guide](phonesync/DOCS.md), [HTTPS guide](docs/19-https-duckdns-and-guest-dns.md) and [cellular guide](docs/21-cellular-access.md). The add-on can also run without the plugin, from
plain FPP MultiSync, but with coarser timing.

## Install (on FPP)
Until it is listed in the Plugin Manager: Content Setup → Plugin Manager → paste
`https://raw.githubusercontent.com/bcarriveau/xlisten/master/pluginInfo.json` into the plugin-URL box → Get Plugin
Info → Install. Updates then come through the Plugin Manager (it needs a git checkout: a folder copied in by hand
cannot update; delete it and install as above, your settings in `config/plugin.xlisten` are kept). Or by hand:
```bash
cd /home/fpp/media/plugins && git clone https://github.com/bcarriveau/xlisten.git && cd xlisten && bash scripts/fpp_install.sh
```
On FPP 9.x, restart fppd afterwards (the plugin ships `callbacks.sh`, which fppd needs in order to `dlopen` the library). Then:
1. On the **player**, enable *Send MultiSync* (Status/Control → MultiSync), or run the plugin on a **remote**.
2. Put matching audio in the music folder: the playlist's media file, or `<sequence-name>.mp3` for sequence-only entries.
3. Open *Status → Phone Sync* for the visitor link, connected-phone count and QR sign.
Settings (*Content Setup → Phone Sync*): `Port`, `GlobalOffsetMs`, `Enabled`, `ForwardTo` (`<HA-IP>:32399` for the
add-on), `ServeLocally` (turn off when the add-on serves the phones), `ForwardProtocol` (leave empty; `1` forces the old
v1 relay format, for comparison).


## Music licensing

Making audio available to the public, especially over the internet, may require performance, streaming or other rights. Obtain the applicable permissions. Public audio URLs are not authenticated or DRM-protected.

## License

TODO (Bill to choose; all code here is original apart from `www/qrcode.js`, which is MIT).
