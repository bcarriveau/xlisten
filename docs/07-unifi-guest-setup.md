# 7. UniFi guest network for visitors (UDM Pro) – setup guide and test plan

> **0.6.29 update:** This guide is for local guest Wi-Fi. Cellular access is optional and uses [doc 21](21-cellular-access.md): public DNS points at the WAN address, local DNS points at HA, and WAN TCP 8443 forwards to the separate restricted HA listener on TCP 8444. Never forward the unrestricted local port or FPP/HA administration. Older menu labels below are historical and may vary by UniFi version.

> **Update (v0.3, Home Assistant add-on):** phones are now served by the `phonesync` add-on on the wired HA box, not
> by the show Pi. Wherever this guide says `PI_IP:8099`, use the **HA LAN IP**, ports **TCP 8443** (HTTPS/wss) and
> **TCP 8099** (HTTP fallback). Guests get **no** rule to the FPP Pi. The Pi only sends timing to HA (UDP 32399, inside
> the LAN). For HTTPS by name (UniFi local DNS record and/or a public A record pointing at the private IP), the
> no-internet behaviour and the updated firewall and hotspot settings, see **`08-ha-addon-https-dns.md` §8.3–8.5**.

Target: **UniFi Dream Machine Pro**, UniFi OS with the built-in Network application, *current* version (Network 9.x/10.x, zone-based
firewall). Notes for older (legacy firewall) versions are marked **[older]**. Bill's exact Network version is still unknown.
Screens are described from Ubiquiti's documentation and third-party 2026 guides, **not** from Bill's console. Names move between
releases, so treat the labels as approximate.

## 7.1 Research summary (sources)

| Topic | Finding | Source |
|---|---|---|
| Hotspot Portal scope | Enable per **WiFi SSID** (Settings → WiFi → Hotspot Portal → Captive Portal) or per **whole network/VLAN** by putting the network in the **Hotspot zone** (Settings → Security/Policy Engine → Zones; needs Network 9.0+ with zone-based firewall) | Ubiquiti, *UniFi Hotspots and Captive Portals*, help.ui.com/hc/en-us/articles/115000166827 |
| Authentication choices | None (just a Login button, optional Terms of Service), Password, Voucher, Payment, Facebook, RADIUS, External Portal Server | same; LazyAdmin *UniFi Captive Portal* guide (lazyadmin.nl/home-network/unifi-captive-portal) |
| Success page | Landing Page → Success Landing Page: message **or Custom URL** | community.ui.com "Slow Redirection Success Landing Page (Custom URL)"; community "Hotspot manager Manager Missing After update" |
| Pre-/post-authorization | *Pre-Authorization Allowances*: hostnames, IPs or subnets guests can reach before login. *Post-Authorization Restrictions*: addresses blocked after login; by default all RFC1918 ranges | help.cloudunifi.com/unifi/setting-up-hotspot |
| Hotspot zone defaults | Hotspot→Internal = *Allow Return Traffic* only, Hotspot→Hotspot and →DMZ blocked, Hotspot→Gateway by policy. Custom zones default to Block All against Internal/VPN/Hotspot/DMZ/themselves and Allow All to External and Gateway | Ubiquiti, *Zone-Based Firewalls in UniFi*, help.ui.com/hc/en-us/articles/115003173168; wundertech.net guest-VLAN guide |
| Pre-auth beats firewall | Hotspot post-authorization restrictions are enforced at the AP and **override zone policies**; to let guests reach a LAN host you must add it to Pre-Authorization Allowances. Community consensus: a **custom zone** is far easier for "guests may reach one LAN host" | community.ui.com threads "Allow access from Hotspot zone to specific Internal devices?", "new to ZBF zone madness" |
| Client Device Isolation | Per-SSID, blocks guest↔guest on the **same AP** only. "Device Isolation (ACL)" for cross-AP | community "Recent network settings update weirdness?"; ifeeltech.com guest VLAN guide |
| External Portal Server | Controller redirects to `http://<portal-domain>/guest/s/<site>/?ap=..&id=<client MAC>&t=..&url=..&ssid=..`. The field takes **a hostname/IP only: no port, no path**, so the portal must listen on **port 80** | help.ui.com/hc/en-us/articles/31228198640023; community "How to add a External Portal URL?", "Change default Port for External portal server" |
| Authorizing from an external portal | Network API v1 (Network app 9.1.105+): `POST /v1/sites/{siteId}/clients/{clientId}/actions {"action":"AUTHORIZE_GUEST_ACCESS",...}` with an **API key** created under Network → Control Plane → Integrations | help.ui.com/hc/en-us/articles/31228198640023 |
| iOS captive sheet (CNA) | Mini-browser: no persistent cookies/storage, closes when you change app, **"Done" only appears after a full-page navigation that reaches the probe URL; "Cancel" disconnects**; cannot be forced into Safari | Wireless Broadband Alliance *captive-behavior* (captivebehavior.wballiance.com); github.com/msmitty12/Captive-Network-Portal-Behavior; divideandconquer.se 2017 |
| Android sign-in UI | System WebView (not Chrome), closes automatically once online. `intent://…;package=com.android.chrome` links are the usual way out | developer.android.com `CaptivePortal`; netams docs |

## 7.2 Decision

**Recommended (Option A): a dedicated guest VLAN in a *custom firewall zone*, a normal Wi-Fi SSID (WPA2 password or open), and one
firewall policy "Show Guests → Pi, TCP 8099". No captive portal.**
Why:
1. It is the only setup where isolation is *port-precise*. Hotspot "pre-authorization" is host-level, so exempting the Pi would also
   expose its **FPP web UI (port 80, no login by default) and SSH** to every guest. A custom-zone policy can say "TCP 8099 only" and
   the zone's default Block All covers everything else.
2. No captive portal means no iOS CNA / Android sign-in webview, which is the biggest risk to audio. The visitor flow is
   *scan QR → join Wi-Fi → scan 2nd QR → real Safari/Chrome*. Internet access stays on, so phones show a normal online Wi-Fi
   (no "No Internet" prompts).
3. It uses only documented, stable features (zones, WiFi, policies); Hotspot-zone quirks are avoided.

**Option B (if Bill wants the branded portal / Terms): built-in UniFi Hotspot portal, Authentication = None (+ Terms of Service),
Success Landing Page = Custom URL `http://<pi-ip>:8099/welcome.html`, Pre-Authorization Allowance = the Pi's IP.** The plugin
serves `welcome.html` (explains, and offers a hand-off to the real browser). Costs: pre-auth exposes *all* Pi ports (set an FPP UI
password, see 7.5), and the player may end up inside the CNA sheet, where audio is not expected to survive (7.4).

**Rejected: External Portal Server on the Pi.** (1) The controller can only redirect to port 80, which on the Pi is FPP's Apache. (2) The
UniFi `/guest/s/<site>/` path would need an Apache rule inside FPP's config, which FPP may regenerate. (3) Authorizing a guest needs a UniFi
**API key stored on the Pi**. We don't need to authorize at all, because Option B's built-in portal does it and Option A has no portal.
`welcome.html` ignores UniFi's `id/ap/ssid/url/t` parameters on purpose. If someone still wants it, put a reverse proxy on port 80
that 301s `/guest/s/` to `:8099`, as community posts describe.

## 7.3 Option A step by step (UDM Pro, Network 9/10, zone-based firewall)

Prerequisites: the Pi has a **fixed IP** (Client Devices → the Pi → Settings → Fixed IP Address, or a DHCP reservation). Write it down: `PI_IP`.
The plugin is installed and the player works from a laptop on the show network at `http://PI_IP:8099/`.

1. **Create the zone.** Settings → Policy Engine → Zones (grid icon) → *Create Zone* → name **Show Guests** → Save. In the zone matrix
   the new row should read *Block All* to Internal, VPN, Hotspot, DMZ and itself, and *Allow All* to External and Gateway.
2. **Create the network.** Settings → Networks → *Create New*: Name `ShowGuests`; Router = the UDM Pro; **Zone = Show Guests**; Auto-Scale
   Network (or e.g. `10.40.0.1/24`, VLAN ID Manual `40`); DHCP on; **Allow Internet Access** on (recommended). *(Screenshot to take: the
   network form with the Zone dropdown.)*
   - **[older]** legacy firewall: create the network with **Guest Network** (Network Isolation) ticked instead of a Zone.
3. **Create the Wi-Fi.** Settings → WiFi → *Create New*: Name e.g. `ShowAudio`; Network `ShowGuests`; type **Standard** (not Hotspot);
   WPA2 with a simple password (or Open if you prefer; the QR sign handles either); Broadcasting APs: the APs near the viewing area; Advanced → Manual →
   **Client Device Isolation** on. Band: leave 2.4 + 5 GHz so older phones work.
4. **Check the switch path.** UniFi switches pass every VLAN by default. A third-party switch between the AP and the UDM must trunk VLAN 40.
5. **Allow guests → player only.** Settings → Policy Engine → Zones → matrix cell **Show Guests → Internal** → *Create Policy*:
   - Action **Allow**; Source: Zone Show Guests, any device; Destination: Zone Internal (the Pi's network), **IP address = PI_IP**;
     Protocol **TCP**, Destination port **8099**; *Auto-allow return traffic* on; name it `Show audio to Pi`. Enable it.
   - Leave the default *Block All* below it. Do **not** add any other Show Guests → Internal allow.
   - **[older]** legacy: Settings → Security → Firewall & Security → *Create New Rule* → Type **LAN In**, Action **Accept**,
     Protocol TCP, Source = Network ShowGuests, Destination = Address `PI_IP` port `8099`; make sure it is listed
     **above** the guest "block LAN" rules (rule order matters). Add a LAN In **Drop** rule from ShowGuests to RFC1918 if the guest network isn't isolated.
6. **Optional hardening.** Add a second policy Show Guests → Gateway **block** for UDM management ports if you don't want guests seeing the
   UniFi login page (the custom zone allows Gateway by default so DHCP/DNS work). Easiest: block TCP 22, 80, 443 to the gateway and leave DNS/DHCP.
   *(Verify that DNS still works after you add it.)* Optionally rate-limit the SSID or schedule it off after the show (WiFi → Advanced → Scheduled).
7. **Print the sign.** FPP → Status → Phone Sync → *Printable QR sign*. Enter SSID + password (blank for open) and the player URL
   `http://PI_IP:8099/`. The sign has two QR codes: (1) join Wi-Fi, (2) open the player.

## 7.4 Option B step by step (built-in portal; only if you want a branded splash/terms)

1. Network in the **Hotspot** zone: Settings → Networks → Create New → Zone = **Hotspot** (Isolate Network greys out because the zone does that job).
   *Or* Hotspot Portal on a single SSID (Settings → WiFi → *Hotspot* → Captive Portal) and no zone change.
2. Wi-Fi: Network = that network, type **Hotspot** (it clears the password: guests join an open SSID).
3. Client Devices → **Hotspot** → *Landing Page*: Authentication **None** (guests just tap Login; optionally enable Terms of Service); branding; then
   Settings tab: **HTTPS Redirection Support = off** (avoids "Cannot Verify Server Identity" errors when redirecting to a custom URL),
   **Encrypted URL** irrelevant, Success Landing Page → **Custom URL** = `http://PI_IP:8099/welcome.html`.
4. **Pre-Authorization Allowances**: add `PI_IP`. Remove `PI_IP` from the **Post-Authorization Restrictions** if it is covered by the default
   `192.168.0.0/16, 172.16.0.0/12, 10.0.0.0/8` entries. Replace those with narrower ranges, or accept that pre-auth entries take
   precedence. (Community reports: these AP-level lists win over zone policies.)
5. **Port exposure.** The allowance cannot name a port, so guests can try `PI_IP:80` (FPP UI) and `:22`. Do all of: set an **FPP UI password**
   (FPP → Settings → UI, then restart), add Hotspot → Internal **block** policies for TCP 22/80/443 to `PI_IP` *and verify them from a guest phone*. If they
   don't take effect, use Option A.
6. **iOS/Android sign-in sheet.** After the guest taps Login the sheet shows `welcome.html`. The sheet is a limited mini-browser.
   - iOS: the sheet's button turns to **Done** after a full-page navigation that reaches Apple's probe, which will work because UniFi has authorized the client. Leaving the sheet
     kills whatever it was playing. **We therefore never rely on the sheet:** `welcome.html` tells the guest to tap Done, then open Safari at the URL
     (also on the sign as QR #2). The visitor can scan QR #2 with the Camera app, which opens real Safari.
   - Android: the sign-in webview closes by itself when online. `welcome.html` shows an "open in Chrome" `intent://` link.
   - Whether audio plays *inside* the sheet at all is **unverified**: treat it as not viable (no persistent storage, closes on app switch, no background).

## 7.5 Visitor instructions (put on the sign; also on `welcome.html`)
1. Scan QR 1 (or choose Wi-Fi **ShowAudio**, password on the sign).
2. If the phone says “No Internet Connection”/“Unsecure network”, choose **Keep using / Stay connected**. (Option A has internet, so you normally won't see this.)
3. Scan QR 2 with the Camera app (or open Safari/Chrome and type the address). Do **not** use the Wi-Fi sign-in window for listening.
4. Tap **Tap to listen**. Volume up. Keep the page open; you can lock the screen on most phones, but if the sound drifts, reopen the page.
5. Bluetooth/car sound late? Use the **delay slider** on the page.
Player dependencies: none external. `index.html`, `sync-engine.js`, `qr.html`, `qrcode.js`, `welcome.html` all load from the Pi. There are no fonts, CDNs or analytics,
so it works with no internet at all. Phones that auto-leave a "no internet" Wi-Fi are handled by the sign text above (an OS setting we can't override).

## 7.6 What the plugin does for captive networks
- `MiniServer` answers OS probe paths (`/hotspot-detect.html`, `/library/test/success.html`, `/generate_204`, `/gen_204`,
  `/connecttest.txt`, `/ncsi.txt`, `/success.txt`) with the "success" body, and `/welcome` → `/welcome.html`. On UniFi the gateway answers the
  real probe hosts (captive.apple.com etc.) so these are used only in a "no router" setup that DNS-redirects names to the Pi
  (appendix 7.9); they are harmless otherwise.
- `welcome.html` is the portal landing/hand-off page for Option B.

## 7.7 Test plan (Bill, ~30 min, one iPhone + one Android + a laptop on the show network)
Option A:
1. From the laptop on the **show** network: `http://PI_IP:8099/` loads and `/status.json` shows `"ws":…`. Start a playlist with MultiSync on.
2. Phone on **cellular only → join ShowAudio**. Check phone's IP is in the guest subnet (Wi-Fi details).
3. Phone browser: `http://PI_IP:8099/` → loads player; tap listen; audio plays and locks (status line shows err < 30 ms after ~10 s).
4. **Isolation checks from the phone** (all must fail/time out): `http://PI_IP/` (FPP UI), `http://PI_IP:22`, `http://<UDM IP>/` (UniFi login)
   (if you did the optional hardening), another LAN device e.g. your NAS/controller IP, and ping from a second guest phone (client isolation).
   Internet (`example.com`) should load (if Allow Internet Access is on).
5. Lock the screen 2 minutes: does audio continue? unlock: does it re-sync? Walk away from the AP to force a Wi-Fi drop and back.
6. Change songs: does the next track start in sync without touching the phone? (The iOS question flagged in doc 06.)
7. With 5+ phones (family), compare by ear using the click-track songs (`tools/make-test-media.sh`).
Option B (additionally): join the open SSID, confirm the sheet appears, tap Login, confirm it lands on `welcome.html`, Done appears (iOS) / sheet closes (Android),
then open the player in the real browser; confirm that guests cannot reach `PI_IP:80`.

## 7.8 What can only be verified on real UniFi + phones
Portal sheet behavior and audio in it; Hotspot-zone precedence between pre-auth and zone policies; whether DNS/DHCP survive the optional Gateway block;
client isolation across APs; roaming between APs (WebSocket reconnect); power-save behavior of iOS/Android with the screen off.

## 7.9 Appendix: "no router" Pi hotspot (not built)
Research only. FPP 9.5 networking: **systemd-networkd + wpa_supplicant@, with NetworkManager, dhcpcd and ifupdown removed** at install
(`SD/FPP_Install.sh` ~L404, L585-612). `fppinit` (`src/boot/FPPINIT.cpp`) **regenerates** `/etc/systemd/network/10-<if>.network`,
`/etc/wpa_supplicant/wpa_supplicant-wl*.conf` and `/etc/hostapd/hostapd.conf` from FPP settings on every boot/network change
(`setupNetwork()` ~L556-870, `compareAndCopyFiles()`), and stops hostapd if tethering isn't enabled (L850-860). FPP has its own tether mode:
settings `EnableTethering`, `TetherInterface`, `TetherSSID`, `TetherPSK` (`CreateHostAPDConfig()` L507: hw_mode g, channel 11, WPA2-CCMP,
address **192.168.8.1/24**, systemd-networkd built-in DHCP server). Anything that edits those files is overwritten, so a hotspot must go
through FPP's tether settings, with extras (DNS redirect, firewall) outside the files FPP writes. Not needed for UniFi.
