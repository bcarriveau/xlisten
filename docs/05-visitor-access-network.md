> **Historical generic network notes.** Current local Wi-Fi setup: [doc 19](19-https-duckdns-and-guest-dns.md); optional cellular: [doc 21](21-cellular-access.md). FPP-only HTTP remains useful on the LAN but trusted HTTPS is required for microphone calibration. Do not expose FPP or the unrestricted HA backend to the internet.

# 5. Visitor access: QR codes, Wi-Fi, captive portal (notes)

**Baseline (works today).** Visitors join a Wi-Fi network that can reach the FPP and scan the QR code from
`http://<fpp>:8099/qr.html` (FPP UI → Status → Phone Sync → "Printable QR sign"). The sign can include a second
`WIFI:T:...;S:...;P:...;;` QR that joins the network in one scan on iOS 11+ and Android 10+.

**Recommended for a public show:** a separate visitor network.
- Option A: a cheap travel router or AP in "guest/AP isolation" mode. Its firewall allows visitor → `<fpp>:8099` only.
  This keeps phones away from FPP's admin UI (no login by default) and from your controllers.
- Option B: a second Wi-Fi adapter on the Pi (USB, nl80211) running hostapd + dnsmasq, as UndocEng/fpp-listener-sync
  does. iptables allows only port 8099 (and DNS/DHCP) from that interface. FPP's own "tethering" AP mode exists, but it
  shares the admin UI.
- Pi onboard Wi-Fi in AP mode handles roughly 10–20 phones well. For a crowd (50+), use a real AP. Audio is about
  1 MB/min per phone at 128 kbps, so 100 phones each loading a 4-minute song is about 400 MB of bursty traffic per song.

**Captive portal.** dnsmasq `address=/#/<pi-ip>`, plus answering the OS probe URLs (`/hotspot-detect.html`,
`/generate_204`, `/connecttest.txt`) with a redirect to `http://<pi-ip>:8099/`. That makes the "Sign in to network"
sheet pop up. Caveat: iOS's captive sheet is a limited browser. Audio stops when it closes, and it can't stay in the
background. The portal page should therefore say "Open in Safari/Chrome" and show the URL or QR, not host the player itself.

**HTTPS.** Not needed for the core feature: `<audio>`, WebSocket and `playbackRate` all work over plain HTTP. HTTPS (a
secure context) is only required for the Screen Wake Lock API, service workers (offline/installable PWA) and
"Add to Home Screen" as a real PWA. On a LAN without internet that means a self-signed certificate, which brings scary
browser warnings, so it isn't worth it for visitors.
