# FPP Phone Sync (Home Assistant add-on)

Visitors scan a QR code and hear the show audio on their phones, in sync with
the lights. It works like PulseMesh, but nothing leaves your network.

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
The development importer uses the FPP HTTP API on the trusted LAN (port 80), not the visitor port. In Home Assistant, open the app Web UI, enter the FPP LAN IPv4, load playlists and select Import. The import is idle-only and rate-limited; status and final file counts update automatically. It preserves unowned files and never deletes audio. Existing manual uploads still work. Automatic discovery and automatic relay configuration are not yet implemented.

1. In Home Assistant: **Settings → Apps → Install app** (the App store; older versions say *Add-ons → Add-on Store*).
2. Top right **⋮ → Repositories**, paste `https://github.com/bcarriveau/xlisten`, **Add**, **Close**.
3. Reload the store page. Under **FPP Phone Sync add-ons** open **FPP Phone Sync** and **Install**. It builds on your box
   the first time (a few minutes).
4. Put the show audio in **`/media/phonesync`**. It is the same audio as in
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

## 2. Point FPP at the add-on
In FPP, go to **Content Setup → Phone Sync** and set:

| Setting | Value |
|---|---|
| Forward timing to | `<HA LAN IP>:32399` |
| Also serve phones from this FPP | **off** (the Pi only sends timing) |

Restart fppd. Add-on log line to look for: `relay (PSYN) on udp :32399`.
On the add-on, `http://<HA-IP>:8099/status.json` should show
`"input":{"active":"relay"…}` while a song plays.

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

The restricted listener allows only the visitor player, its required scripts/config,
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
404 from cellular. Confirm local status still works. Cellular sync and router
configuration require real-world verification.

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

Use **A**, and optionally **B** as a backup. Phones that use their own DNS,
such as Android "Private DNS", only see B. Full details, firewall rules and
no-internet behaviour are in `docs/08-ha-addon-https-dns.md` in the project
repository.

## 5. Timing: match your speakers (two settings, set once)
Plus (+) always means **the phone plays EARLIER**. Use it when the sound is **late** (it comes after the lights, the radio or the speakers).
Minus (−) means the phone plays later (the sound is early).
- **Per phone (visitors, by ear):** *Timing* on the player page. **Start at 0** on every output, then use +5 / +50 (sound late) or −5 / −50
  (sound early) until a drum hit sounds like **one** hit (a double hit = still off). The phone only *estimates* the delay of a Bluetooth
  speaker or car (Chrome's number can be off or move), so expect those to need tuning; nothing here claims they are corrected for you. When it sounds right, tap
  **Sounds right, remember this**: from then on the phone **holds exactly that total** (browser-reported delay + your change) even if Chrome later
  reports a different delay (*calibrated mode*; until you tap it the phone follows Chrome's number, *automatic mode*). The total is saved across
  refreshes only if the browser gives the output a name (otherwise it is held for this visit and a refresh starts at 0), and is restored
  from the first sound on the next visit or when that speaker reconnects (message + Undo). **A change you did not confirm is forgotten when you
  refresh** (0.6.9; the standard `<audio>` player, e.g. iPhone, still remembers its offset because it has no browser delay estimate to go wrong).
  Only a real route change (a device event, or a different output name) leaves calibrated mode; a change of Chrome's own number never does. The timing log (under the sync meter) has Copy, Reset sync, Reset audio clock, Reset Bluetooth compensation
  and Reset all; `?lock=1` turns on the experimental in-session latency lock.
- **Whole show (you, the host): `global_offset_ms`** (add-on option below, also shown on `status.html`). Use it **only** if your FM radio or
  street speakers are not in time with the lights/show. To measure it: put a phone on its **own speaker** at timing 0 right next to the radio.
  If the phone is **ahead** of the radio (the radio sounds later), enter a **negative** number (phones play later); if the phone is **behind**,
  a positive one. Start at 0 and move in steps of 20-40 ms. PulseMesh calls the same thing a source "playback offset" (they suggest starting around 80 ms because
  phones tend to run ahead of a Pi sound card or FM chain). Every phone gets it automatically; per-phone Bluetooth tuning is on top of it.
- *Auto-sync (Beta)* under the Timing box is an extra: on a Bluetooth speaker it only advises (see `docs/20`).

## 6. Microphone test (does this phone hear its own beeps?)
Open `/mic-test.html` on the same address as the player (use the **https** one, port 8443, otherwise the browser refuses the microphone). It is also linked under *Details* in the Auto-sync box. It does not use the show, the sync engine or any offset, and nothing is uploaded or applied. Run in this order and press **Copy report** / **Download WAV** on each result:
1. **Record my voice** (6 s): the level bar must move. If the card says stage 1 FAIL the phone is not giving the browser microphone samples at all.
2. **Self-play with Bluetooth OFF** (phone speaker): the phone plays the chirps and listens. Stage 2 says whether each of the three test signals was recognised. **The most useful thing to send back is the WAV and report of a self-play run with Bluetooth OFF where the chirps were NOT found** (stage 1 PASS, stage 2 FAIL): it shows whether Android's voice processing is removing them.
3. **Self-play with Bluetooth ON** (audio going to the speaker/car): same, and send it too.
4. **Strict microphone request** (setting at the top) and then the normal one, same test: the report shows whether the browser accepted or refused `{exact:false}` and which echo-cancellation / noise-suppression / auto-gain flags were granted.
5. Optional: **listen for external chirps** on this phone while a second phone presses **Play test signal**; and the same page in Firefox on the same phone (Firefox has no capture-timestamp reader, the rest works).
Test signals: the short sweep Auto-sync uses today, a longer low sweep and a coded-noise burst; "compare all three" runs them in one go (about 30 s). Auto-sync itself can be told to use another one by adding `&signal=sweep400` or `&signal=noise500` (and `&mic=strict`) to the player address.

## 7. Measuring a Bluetooth speaker or car (Chrome on Android)
Open **Auto-sync (Beta)** under the Timing box. It has two numbered cards:
1. **Step 1, once per phone:** turn your phone's Bluetooth off (or unplug from the car) and turn the car radio down, then tap **Step 1: measure this phone** (about 20 s, uses the phone's own speaker). If you just disconnected, the phone waits a moment and checks again (0.6.13). When it shows the checkmark it is saved for this phone; next time go straight to step 2. If it still says it looks like Bluetooth, or there was too much noise, do what it says and tap again.
2. **Step 2, each speaker / each drive:** turn Bluetooth back on or reconnect Android Auto / CarPlay, start the show, then tap **Step 2: Auto-sync Bluetooth / car**. It says either "Your speaker is N ms behind; fixed" or "Chrome was already right; nothing changed". Undo puts it back.
3. **Listen to the lights.** If it sounds right tap **Remember this**. From then on that timing comes back after a refresh, even for a speaker or car that has no name on the phone: the phone recognises it by Chrome's own estimate. If that estimate is quite different next time, it asks "Same speaker as last time?" instead of guessing.
Car (Bluetooth or Android Auto): the delay can change from drive to drive, so do step 2 again each drive. All numbers are under *Details* below the cards; the Timing log records every measurement, restore and ignored Chrome reading.

## Options
| Option | Default | Meaning |
|---|---|---|
| `music_dir` | `/media/phonesync` | Audio folder. Anything under `/media` or `/share` works. |
| `http_enabled` | `true` | Plain HTTP on `http_port`, for the fallback and captive-portal hand-off. |
| `http_port` | `8099` | HTTP port. |
| `ssl` | `true` | Turn on HTTPS when the certificate files exist (otherwise it stays on http and logs a warning). |
| `domain` | empty | Your DuckDNS (or own) name, e.g. `yourname.duckdns.org`. Used for the secure link phones are sent to and to check the certificate matches. Empty = read the name from the certificate. |
| `certfile` / `keyfile` | `fullchain.pem` / `privkey.pem` | Files in `/ssl`. |
| `https_port` | `8443` | HTTPS and wss port. |
| `multisync_listen` | `true` | Also accept plain FPP MultiSync on `multisync_port`, used when no relay is present. |
| `multisync_port` | `32320` | FPP MultiSync port. Leave it as is. |
| `relay_port` | `32399` | UDP port the FPP plugin forwards timing to. |
| `global_offset_ms` | `0` | **Match your FM radio / street speakers.** Show-wide timing for every phone. Positive = phones play earlier, negative = later. Leave at 0 unless a phone on its own speaker is out of time with the radio (see section 5). |
| `max_clients` | `400` | WebSocket client limit. |

The add-on uses host networking. It needs to receive FPP's multicast and
broadcast, and guests reach it on the HA host's own IP. Make sure the ports
above don't clash with other add-ons.


## 0.6.14 diagnostic: AudioContext latency hint A/B/C

Use the secure player URL with `?engine=webaudio&latency=interactive&debug=1`, then repeat with `balanced` and `playback`. Each reload creates a new context. Switch Bluetooth off, keep the same volume/position, start the player and run Step 1. Copy Details and the timing log; repeat three times per mode. Run the matching standalone mic-test page with `?latency=interactive`, `balanced`, and `playback` (self-test), without running the player in another tab. Compare base/output latency, capture-loop and graph-loop times, and audible show sync at zero. The hint is requested, not a guaranteed hardware buffer setting. A different round trip alone cannot distinguish output buffering from capture/timestamp bias. Baselines and verified profiles are isolated by hint; use `?latency=default` to return to playback. One-button calibration remains experimental and is not enabled by this change.
