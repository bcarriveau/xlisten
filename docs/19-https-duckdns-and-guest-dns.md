# 19. HTTPS with DuckDNS, and the guest-Wi-Fi DNS record

Why: a phone only lets a web page use its **microphone** on a secure page (`https://`). Auto-sync (the one-tap chirp
calibration, `docs/20`) needs the mic, so the player must be reachable over https with a certificate the phone trusts.
Plain `http://<HA-IP>:8099/` keeps working for listening; it just says "Auto-sync needs the secure link".

For local-only use, no port forwarding or open WAN ports are needed: the certificate is proved over DNS (Let's Encrypt DNS-01), and the
guest Wi-Fi's DNS points the name at the Home Assistant box's *private* address.

Placeholders used below: `<yourname>.duckdns.org` is your DuckDNS name, `<HA-IP>` is the Home Assistant box's LAN IP.

## Step 1: a DuckDNS name (once, 2 minutes)
1. On https://www.duckdns.org sign in and add a subdomain, for example `<yourname>`.
2. Copy the **token** shown at the top of that page. It is a secret: paste it only into the HA app in step 2, never into chat,
   email or a repo.

## Step 2: the DuckDNS app in Home Assistant gets the certificate
1. **Settings → Apps → App Store**, install **Duck DNS** (older HA versions call it an add-on).
2. On its **Configuration** tab:
   ```yaml
   domains:
     - <yourname>.duckdns.org
   token: <paste your DuckDNS token here, in HA only>
   lets_encrypt:
     accept_terms: true
     certfile: fullchain.pem
     keyfile: privkey.pem
   ```
3. **Start** it (turn on *Start on boot* and *Watchdog*). Open its **Log** and wait for a line about the certificate being
   created. It writes `/ssl/fullchain.pem` and `/ssl/privkey.pem` and renews them by itself (about every 60 days).
   The certificate is for exactly `<yourname>.duckdns.org`: the player's address must use that exact name, not `show.<yourname>...`.

## Step 3: the FPP Phone Sync app uses it
On the **FPP Phone Sync** app's **Configuration** tab (these are the defaults except `domain`):
```yaml
ssl: true
domain: <yourname>.duckdns.org
certfile: fullchain.pem
keyfile: privkey.pem
https_port: 8443
http_enabled: true      # keep the plain-http fallback on 8099
```
Restart the app. Its log should say:
`HTTPS on :8443 ...` and `Secure link for phones (needed for Auto-sync): https://<yourname>.duckdns.org:8443/`.
A warning line instead means something is off: the certificate is for another name than `domain`, the files are missing
(it then stays on plain http so the show still works), or the certificate expires in under 14 days. The same facts are on
`http://<HA-IP>:8099/status.html` (the **Secure link** line).

## Step 4: UDM Pro, so guests find the name (the one DNS record)
Create a local DNS record: **`<yourname>.duckdns.org` → `<HA-IP>`** (Host/A record).
Where it lives depends on the UniFi Network version:

| Network version | Menu |
|---|---|
| 9.0 and 10.x | Settings → Routing → DNS |
| 9.3 | Settings → Policy Engine → DNS → Create DNS Record |
| 9.4 | Settings → Policy Table → Create New Policy → DNS → Host (A) |

Guests use the gateway as their DNS by default, so this works for them without internet, and the DNS-rebinding filters
that block "public name → private IP" never see it (the gateway answers locally). Leave the guest network's DHCP DNS on
**Auto**; do not hand out 8.8.8.8 there. Give the HA box a **fixed IP / DHCP reservation** so the record stays right.

Guest firewall (UniFi blocks guest → LAN by default): allow **guest network → `<HA-IP>`** on **TCP 8443** (and **TCP 8099** for
the plain-http fallback). Nothing else, and nothing to the FPP Pi. If the Pi is on a different VLAN than HA, the Pi also needs
**UDP 32399 → `<HA-IP>`** (the timing relay), as before.

Phones that ignore the gateway's DNS (Android *Private DNS* set to a hostname, a VPN, iCloud Private Relay) cannot resolve
the name. For them either turn that off, or additionally publish the same name at DuckDNS with the HA **private** IP
(DuckDNS app option `ipv4: <HA-IP>`); some routers drop such public answers ("DNS rebinding protection"), which is why the
local record above is the main path. **Never publish the private IP in public DNS for cellular mode.** See doc 21.

## Step 5: check it, from a phone on the guest Wi-Fi
1. Open `https://<yourname>.duckdns.org:8443/`. A padlock and no warning means the certificate and DNS are right.
2. Tap the big button, then **Timing → Auto-sync (Beta)**. If it says "needs the secure link" you are on plain http.
3. QR code: print `https://<yourname>.duckdns.org:8443/` (`/qr.html` on the add-on makes one).

## Optional cellular access
Keep the local DNS record, set public DuckDNS to your WAN IP, enable `cellular_enabled: true` and `public_https_port: 8444`. Forward only WAN TCP 8443 → HA TCP 8444 after verifying the restricted listener. See [full setup and acceptance checklist](21-cellular-access.md).

## What does not need HTTPS
Listening, Adjust timing, status and the show itself. Only the microphone (and the screen Wake Lock) need the secure link.

## Installing and updating the app (GitHub repository, one path)
1. **Settings → Apps → Install app → ⋮ → Repositories**, add `https://github.com/bcarriveau/xlisten`, **Add**, **Close**.
2. Reload the page, open **FPP Phone Sync** (under *FPP Phone Sync add-ons*), **Install**.
3. Open its **Configuration** and set `ssl: true`, `domain: yourname.duckdns.org` (options are not carried over from a
   local copy; re-enter them). **Start**. The log says the version, `Music folder: /media/phonesync (N files)` and `HTTPS on :8443`.
4. **Updates:** HA shows an **Update** button on the app when a new version is on GitHub (⋮ → Check for updates to look now).

### Moving from the old local copy (one time)
The GitHub app and the local app in `/addons/phonesync` are different apps (different slug), so do this once:
1. Install the GitHub one as above and enter its options. (Only one of the two can listen on ports 8099/8443.)
2. **Stop and uninstall** the old *local* **FPP Phone Sync** (Settings → Apps; the one under *Local add-ons*).
3. In Studio Code Server, delete the folder **`/addons/phonesync`** and nothing else.
4. **Do not touch `/media/phonesync`.** That is where the music lives; it is a different folder.
5. Start the GitHub app; check the log says `Music folder: /media/phonesync (17 files)`.

### Fallback: upload a zip from Studio Code Server
Only if GitHub is unreachable from HA. Delete `/addons/phonesync`, drag `phonesync-addon.zip` onto `/addons`, then in the
terminal `cd /addons && unzip phonesync-addon.zip && rm phonesync-addon.zip` (the zip holds the folder `phonesync/`), then
**Check for updates → Rebuild → Start**.

## Troubleshooting
| Symptom | Likely cause |
|---|---|
| Browser says the certificate is invalid | the name in the address is not exactly `<yourname>.duckdns.org`, or you opened `https://<HA-IP>:8443` (a certificate cannot match an IP) |
| Name does not resolve on the guest phone | the UniFi DNS record, or the phone's Private DNS / VPN; test from the phone's browser |
| Name resolves but the page does not load | guest firewall rule to TCP 8443 |
| App log: "certificate is for X, not Y" | the `domain` option differs from the name in the DuckDNS app |
| App log: "expires in under 14 days" | the DuckDNS app is stopped or offline (renewal needs internet from HA about every 60 days) |
