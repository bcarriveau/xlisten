# FPP Phone Sync (Home Assistant add-on)

Visitors scan a QR code and hear the show audio on their phones, in sync with
the lights. Local Wi-Fi is the default; optional cellular access serves the same player and audio from your HA host.

- **This add-on**, on your wired Home Assistant box, holds the music. It
  serves the player page to phones, plus the audio files and the sync
  WebSocket.
- **The FPP show player** (for example a Pi 4 on Wi-Fi) only sends timing:
  about 50 small UDP packets a second, a few KB/s. It never uploads audio.

```
 FPP Pi (Wi-Fi) --timing (UDP 32399)--> HA add-on --https/wss--> phones (guest Wi-Fi)
                                           |  audio, player page
```

## 1. Install (FPP first, then HA)

Install the xListen FPP plugin through FPP Plugin Manager before installing this app.
The playlist importer uses the FPP HTTP API on the trusted LAN (port 80), not the visitor port. In Home Assistant, open the app Web UI, enter the FPP LAN IPv4, load playlists and select Import. The import is idle-only and rate-limited; status and final file counts update automatically. It preserves unowned files and never deletes audio. Existing manual uploads still work. Automatic discovery and automatic relay configuration are not yet implemented.

1. In Home Assistant: **Settings → Apps → Install app** (the App store; older versions say *Add-ons → Add-on Store*).
2. Top right **⋮ → Repositories**, paste `https://github.com/bcarriveau/xlisten`, **Add**, **Close**.
3. Reload the store page. Under **FPP Phone Sync - Stable** open **FPP Phone Sync - Stable** and **Install**. It builds on your box
   the first time (a few minutes).
4. After starting the app, import playlists through **Web UI** (or manually put audio in **`/media/phonesync`**). It is the same audio as in
   FPP's `music` folder, with the **same file names**: `Song.mp3` for the
   `Song.mp3` media entry, or for a sequence-only `Song.fseq`. Any of these
   work: mp3, m4a, aac, ogg, wav, flac. The Samba add-on shows the folder as
   the `media` share.
5. Set the options (`ssl: true`, `domain: yourname.duckdns.org`, see section 3), **Start**, then open
   `http://<HA-IP>:8099/` on a phone.

**Updates.** When a new version is pushed to GitHub, HA shows an **Update** button on the app within a few hours. To check
now: **Settings → Apps → Install app → ⋮ → Check for updates**. Click **Update**; it rebuilds and restarts. Your options
and `/media/phonesync` are kept. The version must go up for HA to offer it (the maintainer bumps `version` in
`phonesync/config.yaml` for every release).

*Older way (local app, no automatic updates):* copy the `phonesync` folder to `/addons/` with Samba or Studio Code Server and
**Check for updates**; it shows under *Local add-ons*. Do not run both at once, the two are separate apps.

### Music import

Open the authenticated **xListen setup** sidebar or app Web UI, separate from the visitor player.

1. Enter the FPP player's private LAN IPv4 and tap **Load playlists**.
2. Select the required playlists, then **Import selected playlists** while FPP is idle.
3. Watch live counts and song results. **Already on HA** means a manually added file was preserved, not compared to FPP. **Unchanged** means an importer-owned file was checked without replacement.
4. To check again, load playlists (saved selections are preselected) and import. No files are deleted; an interrupted run may retain completed files.

Selected media and matching sequence audio are copied where resolvable. Unsupported, missing, nested or dynamic entries may require manual handling. Automatic discovery, scheduled import and relay configuration are not implemented. First field import: 14 files copied; repeat/update tests remain pending.

<img src="../docs/images/current/admin-playlists.png" width="700" alt="Select FPP playlists">

<img src="../docs/images/current/admin-import-complete.png" width="700" alt="Completed music import">

See the [full screenshot gallery](../docs/images/README.md).

## 2. Point FPP at the add-on
In FPP, go to **Content Setup → Phone Sync** and set:

| Setting | Value |
|---|---|
| Forward timing to | `<HA LAN IP>:32399` |
| Also serve phones from this FPP | **off** (the Pi only sends timing) |

Restart fppd. Add-on log line to look for: `relay (PSYN) on udp :32399`.
On the add-on, `http://<HA-IP>:8099/status.json` should show
`"input":{"active":"relay"…}` while a song plays.

The **FPP connection** panel at the bottom of xListen setup shows recent relay reception, the reported timing source, configured/imported FPP address, UDP port, listener count and packet count. Idle shows may not send timing. The MultiSync fallback label does not prove packets are currently arriving. The configured FPP address is not a verified sender identity. The panel is read-only and updates automatically.

<img src="../docs/images/current/admin-fpp-connection.png" width="700" alt="FPP connection panel">

**No plugin?** The add-on also listens for FPP's normal MultiSync. On FPP,
enable *Send MultiSync* and add the HA IP as a unicast remote, or use
multicast. It works, but plain MultiSync only carries about 2 position
updates a second, so the relay is preferred. The relay wins automatically
when both are present.

## 3. HTTPS (recommended)
Phones need HTTPS with a **trusted** certificate for the mic-based
**Auto-sync** (one tap, `docs/20`) and screen wake-lock. The step-by-step setup (DuckDNS app, this app's
options, the UniFi DNS record) is `docs/19-https-duckdns-and-guest-dns.md`; the short version is below. It also avoids "Not secure" warnings.
A self-signed certificate does **not** work on visitors' phones.

1. Get a certificate into `/ssl` with one of these:
   - **DuckDNS add-on**: free `yourname.duckdns.org`. It renews Let's
     Encrypt certificates over DNS-01, so no port forwarding is needed.
   - **Let's Encrypt add-on** with `challenge: dns` and your DNS provider,
     for a domain you own.

   Both write `/ssl/fullchain.pem` and `/ssl/privkey.pem`.
2. Set these options in this add-on:
   ```yaml
   ssl: true
   domain: yourname.duckdns.org   # exactly the name the DuckDNS app has a certificate for
   certfile: fullchain.pem
   keyfile: privkey.pem
   https_port: 8443     # or 443 if nothing else on the HA host uses it
   http_enabled: true   # keep the plain-HTTP fallback on :8099
   ```
3. Make the name resolve to the **HA LAN IP** for guests (next section).
   Then use `https://yourname.duckdns.org:8443/` in the QR code (the certificate is for exactly that name).

nginx in the add-on serves the player, the audio (Range requests) and
**wss://…/ws**. When the DuckDNS or Let's Encrypt add-on renews the
certificate, nginx reloads within an hour; no restart is needed. If
`ssl: true` but the files are missing, the add-on logs a warning and stays
on HTTP so the show still works.

## 3a. Optional cellular access (development preview)

Local-only remains the default. For wireless Android Auto / visitors on mobile data,
enable the separate restricted HTTPS listener in the add-on:

```yaml
cellular_enabled: true
public_https_port: 8444
```

Keep local `https_port: 8443`, `ssl: true`, and your existing trusted certificate.
On the router forward **WAN TCP 8443 → HA LAN IP TCP 8444**, NOT 8443 or 8099.
Do not forward HA 8123, setup 8098, or any FPP/relay ports. Use a publicly reachable WAN IP
and public DuckDNS record; keep the local DNS record pointing to HA for LAN visitors.
The same QR URL works on both networks. Do not add a WAN rule until the restricted listener
has been tested on the LAN. Disable the router rule when not running the show.

The restricted listener allows the welcome/player, required scripts/config, next-song metadata, optional visitor status/start/end/skip endpoints,
audio files (no symlinks, no directory listing), and the timing WebSocket. Status,
debug, QR and standalone mic-test pages remain local. It has request and concurrent
connection limits (32 per source IP, 128 total) and caps each audio response at
256 KiB/s. Shared cellular NAT may cause limits to be reached earlier; limits do not
guarantee total WAN bandwidth or prevent all abuse. Audio is accessible to anyone
who knows a file URL; no authentication or DRM. Check that you have permission to
make your audio available over the internet. Public WebSocket traffic shares the
local timing server; message limits also apply on LAN.

Test with Wi-Fi off: player page, music playback, Step 2, reconnect, and confirm
/status.json, /status.html, /debug/callbacks.json, /qr.html and unknown paths return
404 from cellular. Confirm local status still works. A wired phone-to-PC cellular trial was confirmed in sync by ear on 0.6.29. The actual WAN mapping and deny-route results are not independently confirmed; complete [cellular acceptance](../docs/21-cellular-access.md) before public use.

## 4. Reaching it by name from the guest Wi-Fi
The certificate is for a name, so phones must resolve that name to the HA
host's **private** IP. Pick one of these:

- **A. UniFi local DNS record** (best). Add a Host (A) record
  `yourname.duckdns.org → 192.168.x.y` (the HA IP). Where it lives
  depends on the Network app version:
  - 9.0: *Settings → Routing → DNS*
  - 9.3: *Policy Engine → DNS*
  - 9.4: *Policy Table → New Policy → DNS*
  - 10.x: *Settings → Routing → DNS*

  Guests use the gateway as their DNS by default, so it just works, even with
  the internet down.
- **B. Public A record pointing at the private IP.** Set the DuckDNS
  add-on's `ipv4:` option to the HA LAN IP (instead of your WAN IP), or add
  the record at your DNS host. Then it resolves anywhere. However, some
  resolvers and routers drop public answers that contain private IPs (*DNS
  rebinding protection*), and it needs working internet DNS.

Use **A**, and optionally **B** for **local-only** use. For cellular, the public DuckDNS record must resolve to your reachable WAN IP, not a private IP. External DNS on Wi-Fi may require NAT loopback or use of the gateway DNS. Full details, firewall rules and
no-internet behaviour are in `docs/08-ha-addon-https-dns.md` in the project
repository.

## 5. Timing: match your speakers (two settings, set once)
Plus (+) always means **the phone plays EARLIER**. Use it when the sound is **late** (it comes after the lights, the radio or the speakers).
Minus (−) means the phone plays later (the sound is early).
- **Per phone (visitors, by ear):** Start at zero and use +5/+50 when sound is late, −5/−50 when early. Tap **Sounds right, confirm** when correct. Web Audio holds the confirmed total for this session independent of Chrome estimates. Stop/Listen keeps calibrated timing on the same output; refresh or change output? Run Auto-sync again. Precision Step 1 stays saved. The standard element player's manual offset has separate behavior. The timing log includes Copy and reset controls; `?lock=1` is an experimental in-session option.
- **Whole show (you, the host): `global_offset_ms`** (add-on option below, also shown on `status.html`). Use it **only** if your FM radio or
  street speakers are not in time with the lights/show. To measure it: put a phone on its **own speaker** at timing 0 right next to the radio.
  If the phone is **ahead** of the radio (the radio sounds later), enter a **negative** number (phones play later); if the phone is **behind**,
  a positive one. Start at 0 and move in steps of 20-40 ms. PulseMesh calls the same thing a source "playback offset" (they suggest starting around 80 ms because
  phones tend to run ahead of a Pi sound card or FM chain). Every phone gets it automatically; per-phone Bluetooth tuning is on top of it.
- Auto-sync can apply a capture-based measured total; the standard player may be advisory. See section 7.

## 6. Microphone test (does this phone hear its own beeps?)
Open `/mic-test.html` on the local secure player address (not the restricted public listener) (use the **https** one, port 8443, otherwise the browser refuses the microphone). It is also linked under *Details* in the Auto-sync box. It does not use the show, the sync engine or any offset, and nothing is uploaded or applied. Run in this order and press **Copy report** / **Download WAV** on each result:
1. **Record my voice** (6 s): the level bar must move. If the card says stage 1 FAIL the phone is not giving the browser microphone samples at all.
2. **Self-play with Bluetooth OFF** (phone speaker): the phone plays the chirps and listens. Stage 2 says whether each of the three test signals was recognised. **The most useful thing to send back is the WAV and report of a self-play run with Bluetooth OFF where the chirps were NOT found** (stage 1 PASS, stage 2 FAIL): it shows whether Android's voice processing is removing them.
3. **Self-play with Bluetooth ON** (audio going to the speaker/car): same, and send it too.
4. **Strict microphone request** (setting at the top) and then the normal one, same test: the report shows whether the browser accepted or refused `{exact:false}` and which echo-cancellation / noise-suppression / auto-gain flags were granted.
5. Optional: **listen for external chirps** on this phone while a second phone presses **Play test signal**; and the same page in Firefox on the same phone (Firefox has no capture-timestamp reader, the rest works).
Test signals: the short sweep Auto-sync uses today, a longer low sweep and a coded-noise burst; "compare all three" runs them in one go (about 30 s). Auto-sync itself can be told to use another one by adding `&signal=sweep400` or `&signal=noise500` (and `&mic=strict`) to the player address.

## 7. Measuring a Bluetooth speaker or car (Chrome on Android)

**Auto-sync** is expanded by default. Use trusted HTTPS and park before calibration.

1. Android Chrome: connect the car or Bluetooth speaker, tap **Listen → Run Quick Auto-sync**. Allow microphone access. No phone-speaker baseline is needed; the test can run before show playback.
2. If a trial is offered, try the measured timing only if the music is not already synchronized. Undo restores the previous timing.
3. When the show plays, compare audio to the lights, fine-tune with +/- if needed and tap **Sounds right — confirm synchronization**.
4. Keep the page open. Stop/Listen retains the Web Audio calibrated value on an unchanged output. Refresh, detected audio output changes or explicit timing resets clear it.

Other Android browsers offer Open in Chrome or Continue. Safari/iPhone defaults to Web Audio when available; select Phone Speaker or Car Audio / Bluetooth and confirm against the lights. Standard Audio fallback supports manual timing. The optional **Precision calibration (two steps)** measures the disconnected phone speaker first (saved per configuration), then the connected output. It remains a fallback; Quick does not require it.

Safari/iPhone uses Web Audio by default when available. Audio delay is rechecked automatically on Listen, a refreshed page, a player/output change and detectable recovery. The visitor can also tap Recheck Audio Delay or Reset timing (clears the manual/confirmed correction). The manual range on iPhone is −1500 to +1500 ms. Automatic delay is a browser estimate; manual confirmation is by ear, not an independent acoustic measurement. Locked-screen CarPlay release acceptance is pending. See [calibration guide](../docs/20-chirp-calibration.md).

## Options
| Option | Default | Meaning |
|---|---|---|
| `music_dir` | `/media/phonesync` | Audio folder. Anything under `/media` or `/share` works. |
| `http_enabled` | `true` | Plain HTTP on `http_port`, for the fallback and captive-portal hand-off. |
| `http_port` | `8099` | HTTP port. |
| `ssl` | `true` | Turn on HTTPS when the certificate files exist (otherwise it stays on http and logs a warning). |
| `domain` | empty | Your DuckDNS (or own) name, e.g. `yourname.duckdns.org`. Used for the secure link phones are sent to and to check the certificate matches. Empty = read the name from the certificate. |
| `certfile` / `keyfile` | `fullchain.pem` / `privkey.pem` | Files in `/ssl`. |
| `https_port` | `8443` | Local HTTPS and wss. |
| `cellular_enabled` | `false` | Opt-in restricted public listener. |
| `public_https_port` | `8444` | Separate visitor HTTPS listener; forward WAN 8443 here. |
| `multisync_listen` | `true` | Also accept plain FPP MultiSync on `multisync_port`, used when no relay is present. |
| `multisync_port` | `32320` | FPP MultiSync port. Leave it as is. |
| `relay_port` | `32399` | UDP port the FPP plugin forwards timing to. |
| `global_offset_ms` | `0` | **Match your FM radio / street speakers.** Show-wide timing for every phone. Positive = phones play earlier, negative = later. Leave at 0 unless a phone on its own speaker is out of time with the radio (see section 5). |
| `max_clients` | `400` | Backend concurrent connection cap; public listener has separate limits. |

The add-on uses host networking. It needs to receive FPP's multicast and
broadcast, and guests reach it on the HA host's own IP. Make sure the ports
above don't clash with other add-ons.


## 0.6.14 diagnostic: AudioContext latency hint A/B/C

Use the secure player URL with `?engine=webaudio&latency=interactive&debug=1`, then repeat with `balanced` and `playback`. Each reload creates a new context. Switch Bluetooth off, keep the same volume/position, start the player and run Step 1. Copy Details and the timing log; repeat three times per mode. Run the matching standalone mic-test page with `?latency=interactive`, `balanced`, and `playback` (self-test), without running the player in another tab. Compare base/output latency, capture-loop and graph-loop times, and audible show sync at zero. The hint is requested, not a guaranteed hardware buffer setting. A different round trip alone cannot distinguish output buffering from capture/timestamp bias. Baselines are isolated by hint; vehicle timing is session-only. Use `?latency=default` to return to playback.

### Visitor Start Show — optional access codes

Enable visitor show start in the HA app configuration, choose the action (playlist or command preset) and enter its exact target. Optionally set a static playlist that guests may interrupt. Code protection is enabled by default; the feature itself is disabled until enabled by the owner. Use the authenticated setup page to generate labeled codes with an individual expiration: 1 hour, 8 hours (default), 24 hours, 7 days, 30 days, or never. Permanent codes survive add-on restarts and remain scoped to the configured show. Revoke individual codes or revoke all codes at any time. Visitors enter their code after choosing a listening method and tapping Listen (FM does not require streaming). The server enforces eligibility and a cooldown. After the show ends, keep the same page open: the Start Show form returns automatically when FPP is idle or playing the configured static playlist. If the configured start cooldown is still active (default 120 seconds, measured from the start request), the form displays a countdown while the start button is disabled. No audio timing is reset.

<img src="../docs/images/current/admin-visitor-codes.png" width="700" alt="Owner visitor code management">

<img src="../docs/images/current/visitor-start-code.png" width="340" alt="Visitor Start Show">

### Visitor Activity

Open **xListen setup** in the Home Assistant sidebar, then scroll below Visitor Start Show to **Visitor Activity**. The newest 200 dispatched show-start, graceful-end and skip requests update automatically. Each entry shows the date/time in your browser's local timezone, the original assigned code label, a non-secret key reference (also shown alongside the active code), and the command result. Open starts are marked Public (no code). An FPP acknowledgement means the command request returned success; it does not prove the lights, playback or lead-out completed. Unconfirmed means FPP did not acknowledge the request; check the actual show before taking further action.

The history survives add-on restarts and code expiration/revocation in private add-on data. It contains no PINs, visitor IP addresses or rejected guesses, and is not exposed to the visitor site. **Clear history** removes the history after confirmation, without revoking access codes. Only activity after updating is recorded.

### Visitor listening flow

The QR welcome page offers FM, Phone Speaker and Car Audio / Bluetooth. Android phone-speaker visitors need no mandatory Auto-sync; car audio retains Quick Auto-sync. Optional visitor show start and code management are configured in the authenticated HA setup UI. Standalone Safari research labs are local-only. Non-Safari iOS browsers receive a Safari recommendation with copy-link and Continue options. See the release acceptance checklist for outstanding physical tests.

### Visitor End Show — optional, code-protected only

Set `visitor_end_enabled: true` in the HA app configuration **only if** both `visitor_start_enabled: true` and `visitor_start_require_code: true` are enabled. The default is false. HA's standard static configuration schema may display the switch even when the prerequisites are off; the server disables the feature unless all three are true.

After a successful code-authorized start, **End Show** appears on the streaming and FM pages while the original visitor-started show is eligible, regardless of whether phone audio is playing. Tap it and enter the exact six-digit code used to start this show in the themed confirmation dialog. Other valid visitor codes cannot stop it. Confirm the request to finish the current FPP item and run the normal playlist Lead Out; configure your lights/switch-off webhooks in that Lead Out. Stopping listening alone never controls FPP. A pending message appears only once FPP reports a graceful stop; an uncertain result is not retried automatically. The authenticated setup page shows stop status.

Stop authorization is scoped to the exact active code and an identifiable, unscheduled FPP playlist run. It works after refreshing, switching listening methods or using another phone/browser, without storing the PIN on the device. The run binding is memory-only and is lost on add-on restart; guesses are rate limited across clients and stale dialogs cannot authorize a later run. FPP must expose the playlist name and start time via `/api/player/status`. Direct playlists and presets directly invoking `Start Playlist` are supported; arbitrary presets or ambiguous runs do not grant stop permission. Revoking or expiring a code blocks further requests. The feature does not promise lights are off until the owner's configured Lead Out actions are verified on a live show.

### Visitor Skip Song

Set `visitor_skip_enabled: true` in Home Assistant's xListen configuration (default: false). It requires `visitor_start_enabled: true` and `visitor_start_require_code: true`, independently of End Show. Only the original code-authorized, identifiable FPP show can be controlled.

**Skip Song** appears on the streaming and FM pages if FPP identifies both the current and immediately following fixed music entries in the main playlist. The confirmation names the next song, warns that it affects everyone and cannot be undone, and asks for the same six-digit code used to start the show. The browser never saves the code. It disappears if the track changes, the show ends, the code expires/is revoked, playback becomes ambiguous, or no eligible next song exists.

The control will not skip across commands, lead-in/out, a playlist boundary, disabled/dynamic items, a finite repeat or the final eight seconds of a song. It also will not control a scheduled or replacement show. FPP's native Next Playlist Item command advances the actual light sequence and music; every listener follows the resulting FPP status. A short cooldown and exact-song token prevent repeat submissions; a lost response is not automatically retried. The server checks the live song immediately before sending the command, but FPP does not offer an atomic conditional skip, so avoid changing playback externally at the same moment.
