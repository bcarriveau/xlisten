# 8. Audio served from Home Assistant, HTTPS, and guests reaching it by name

> **0.6.29 update:** Local-only remains the default; [doc 19](19-https-duckdns-and-guest-dns.md) is the current HTTPS setup. For optional cellular, use [doc 21](21-cellular-access.md) and keep public DuckDNS pointed at the WAN IP, not the private HA IP. Section 8.3 option B below applies only to local-only installations. The original design notes are retained.

## 8.1 Why move the audio off the show Pi
The show Pi 4 is on Wi-Fi because of where the FM transmitter is. Serving a
3–5 MB mp3 to every phone that joins would push that upload through the Pi's
own Wi-Fi link. That is the same link that carries its MultiSync and E1.31
traffic.

The new split:

| Box | Job | Traffic |
|---|---|---|
| FPP Pi 4 (FPP 9.5+, Wi-Fi) | Runs the show; plugin forwards timing (`ForwardTo`) and serves nothing (`ServeLocally` off) | Timing only: ~50 × 40-byte UDP packets/s, under 5 KB/s |
| HA OS Pi (wired) | `phonesync` add-on: player page, audio files, WebSocket, HTTPS | All phone traffic |

The plugin hooks fppd's MultiSync callbacks in-process (about 100/s media
position on 9.5). It forwards about 50/s to the add-on as `PSYN` UDP packets
(`src/Forward.h`). Start, stop and open events are always sent; sync updates
are capped at 50/s.

The add-on (`server/phonesync-server.cpp`) feeds these into the same
`SyncCore` the plugin uses. So the phones get identical sync behaviour, and
the same `www/` player and `sync-engine.js`.

**Fallback with no plugin:** the add-on also decodes plain FPP MultiSync on
UDP 32320, with multicast 239.70.80.80 joined. Broadcast and unicast-remote
work too. This carries only about 2 media syncs/s, so the phones'
smoothing does more work. Expect it to be noticeably less tight. The add-on
uses the relay whenever it has seen a relay packet in the last 3 s, and
ignores MultiSync during that window.

## 8.2 HTTPS design
- The C++ server stays plain HTTP and dependency-free. **nginx inside the
  add-on terminates TLS.** It proxies `/ws` with the WebSocket `Upgrade`
  headers and serves everything else, including audio Range requests, with
  buffering off.
- Certificates come from HA's `/ssl`, which the add-on maps read-only.
  Defaults are `fullchain.pem` and `privkey.pem`, which is what the official
  **Let's Encrypt** add-on writes, with `challenge: dns` (DNS-01) and any of
  its DNS providers. The **DuckDNS** add-on writes the same files after its
  own Let's Encrypt DNS-01 renewal.
- DNS-01 never needs an inbound port. Nothing is port-forwarded, and the
  show stays LAN-only.
- Every hour the add-on checks the certificate file's mtime. If it changed,
  it runs `nginx -s reload`, so renewals take effect without a restart.
- **The HTTP fallback stays on** by default (`http_enabled: true`, port
  8099). It is used by:
  - captive-portal hand-off pages;
  - any phone where name resolution fails (`http://<HA-IP>:8099/` always
    works);
  - debugging.
- If `ssl: true` but the files are missing, the add-on logs a warning and
  serves HTTP, even when `http_enabled: false`. The show never ends up with
  no player.
- The player builds its WebSocket URL from `location.protocol`, so
  `https://` pages use `wss://…/ws` automatically. The Android "open in
  Chrome" intent in `welcome.html` now keeps the page's scheme.

**What HTTPS gives us:**
- A secure context. Required for `getUserMedia` (mic auto-calibration, see
  `docs/09`), the Screen Wake Lock API, and service workers (possible
  offline caching later).
- No "Not secure" label.

The certificate **must be publicly trusted**. A self-signed or private-CA
certificate means every visitor has to tap through a full-page warning, and
some browsers then refuse wss or the mic.

> **0.6.0 correction:** the DuckDNS app's certificate is for exactly `<yourname>.duckdns.org`, so every URL in this chapter uses that
> name (an earlier draft used `show.<yourname>...`, which would not match the certificate). The one-path version of this chapter
> is `docs/19-https-duckdns-and-guest-dns.md`.

## 8.3 Making the name resolve to the HA host's private IP
TLS validation only checks that the name in the URL matches the
certificate. It does not care that the IP is private. So the goal is:
**`<yourname>.duckdns.org` resolves to the HA LAN IP for guests.**

### Option A: UniFi local DNS record (recommended)
Create a Host (A) record `<yourname>.duckdns.org → <HA LAN IP>`. The
menu path depends on the UniFi Network version (per Ubiquiti's help article
"UniFi DNS Records and Local Hostnames" and community posts):
- **9.0:** *Settings → Routing → DNS*
- **9.3:** *Settings → Policy Engine → DNS → Create DNS Record*
- **9.4:** *Settings → Policy Table → Create New Policy → DNS → Host (A)*
- **10.x:** *Settings → Routing → DNS* again

A shortcut: *Client Devices → (HA box) → Settings → Fixed IP Address* plus
*Local DNS Record*. This also pins the DHCP reservation, which you want
anyway.

Properties:
- The gateway answers it authoritatively for every client that uses the
  gateway as its DNS server. UniFi guest and hotspot networks do that by
  default; don't hand out 8.8.8.8 on the guest network.
- It works with **no internet at all**.
- Rebinding filters don't apply, because the answer never comes from
  upstream.
- Doesn't help phones that bypass the gateway's DNS. That means Android
  *Private DNS* set to a hostname (strict DoT to e.g. dns.google),
  browser-level DNS-over-HTTPS, and VPN or iCloud Private Relay setups.
  Option B covers those, as long as there is internet.

### Option B: public A record pointing at the private IP
Publish the private IP in public DNS. With DuckDNS, set the DuckDNS add-on's
`ipv4:` option to the HA LAN IP, e.g. `192.168.1.20`, instead of letting it
detect your WAN IP. With your own domain, add an A record at your DNS host.

Properties:
- It resolves everywhere, so it also works for phones with Private DNS or
  DoH.
- **DNS-rebinding protection.** Some resolvers and routers drop public
  answers that contain RFC 1918 addresses. Examples: dnsmasq `stop-dns-rebind`,
  pfSense and OPNsense defaults, some ad-block/filter DNS. If the UniFi
  gateway or an upstream does this, the name returns nothing. Option A
  sidesteps it because the gateway answers locally. If you enable UniFi
  content filtering or ad blocking, test resolution afterwards.
- It needs internet to resolve, unless Option A is also present (A wins on
  the gateway).
- It leaks the LAN IP of one host in public DNS. That is harmless in
  practice, because the IP isn't reachable from outside.

**Use A, plus B for the Private-DNS phones.** Both records point at the same
IP, so they never disagree.

## 8.4 With no internet on the show network
- **Certificate validation:** works offline. Phones validate the chain
  against their built-in roots. Let's Encrypt certificates carry no OCSP
  must-staple, and LE has ended OCSP, so there is no online revocation
  check to fail.
- **Renewal:** happens on HA. HA needs internet for the DNS-01 API call
  about every 60 days. If HA is offline when renewal is due, the certificate
  expires after 90 days. Phones then get a full-page warning, and the HTTP
  fallback still works. Check the cert expiry before the season starts.
- **Name resolution:** only Option A works. Phones in strict Private-DNS
  mode cannot resolve anything, so they need the IP or HTTP URL fallback.
- **Phones may leave the Wi-Fi.** A Wi-Fi network with no internet is
  treated as second-class:
  - **Android** may keep cellular as its default network. Chrome then sends
    traffic to `192.168.x.y` over mobile data, where it fails, especially
    since the HA IP is on a different subnet than the guest VLAN. The user
    has to accept *"Stay connected / Use this network"*, or turn mobile data
    off.
  - **iOS** shows "No Internet Connection" and can also move traffic to
    cellular with Wi-Fi Assist.

  So **keep internet on the guest network** (Option A in doc 07 already
  does). If it ever goes down, the sign should say "turn off mobile data if
  the page won't load".
- **The audio itself never needs internet.** The page, the audio and the
  WebSocket are all local.

## 8.5 UniFi firewall changes (supersedes the target in doc 07)
The guest policy now targets the **HA host, not the FPP Pi**.

- **ShowGuests → Internal, allow**, destination address `<HA LAN IP>`:
  - TCP **8443**, or 443 if you set `https_port: 443`
  - TCP **8099**, the HTTP fallback (drop it if you turn `http_enabled`
    off)
- **No guest rule to the FPP Pi.** Guests can't reach FPP's web UI or SSH
  at all, which is safer than before.
- **Pi → HA:** UDP **32399**, the relay. Both are on the trusted LAN, so it
  is usually allowed already. If the Pi is on a separate IoT or show VLAN,
  add *Show VLAN → HA IP, UDP 32399*. With the plain-MultiSync fallback
  across VLANs, multicast does not cross subnets; use FPP's unicast remote
  set to the HA IP, UDP 32320.
- **Hotspot (Option B in doc 07):**
  - Pre-Authorization Allowance: the **HA IP**.
  - Success Landing URL: `https://<name>.duckdns.org:8443/welcome.html`,
    or the `http://<HA-IP>:8099/welcome.html` fallback.
  - Guests need DNS before authorizing. The gateway's DNS is reachable from
    the hotspot by default.
- **DNS:** guests must use the gateway's DNS, so leave the guest network's
  DHCP DNS on Auto. If a "block LAN DNS" style rule exists, allow UDP/TCP 53
  to the gateway.

QR code: open `https://<name>.duckdns.org:8443/qr.html` from a laptop
on the guest network. The URL box is editable. Print it.

## 8.6 Verified here (Docker, amd64)
- The add-on image builds from `phonesync/`, about 47 MB, on the HA
  base image `amd64-base:3.20`, which includes bashio.
- The options file controls everything (`/data/options.json`).
- **HTTPS with a certificate verified for its name:** the player page loads,
  an audio Range request returns 206, and a full-file download is
  byte-identical.
- **HTTP fallback:**
  - `http_enabled: false` binds the backend to loopback only.
  - `ssl: true` with a missing certificate falls back to HTTP with a log
    warning.
  - `nginx -s reload` works for renewal.
- **Sync over wss through nginx:** the headless 3-phone simulation passes.
  Run it with `node test/headless-sync-test.js --ws-url wss://127.0.0.1:18443/ws --relay-port 32399`
  and `NODE_TLS_REJECT_UNAUTHORIZED=0` for the self-signed test certificate.
- **Real fppd 9.5.3 in Docker → relay → add-on (https) → 4 headless Chrome
  phones:** see `demo/results-ha/` and the README results table.
- **Plain MultiSync input:** multicast FPPD sync packets at 2/s drive
  start, position and stop.

Not verifiable here: a real HA OS Supervisor install, `aarch64`/`armv7`
builds on the HA Pi, UniFi DNS and firewall, and real phones on HTTPS.
