# 21. Optional cellular access (0.6.28+)

**Default: local only.** No Cloudflare, external hosting service, visitor app or subscription is required. HA serves audio and timing; FPP stays private. For a car using its own Wi-Fi link (wireless Android Auto/CarPlay), mobile data is a possible alternative to the show Wi-Fi. Wireless vehicle compatibility is still unverified.

## Two paths, one QR URL

```text
LAN:  show Wi-Fi -> local DNS (DuckDNS name = HA LAN IP) -> HA:8443
WAN:  cellular   -> public DNS (DuckDNS name = WAN IP)
                  -> UDM Pro WAN TCP:8443 -> HA LAN TCP:8444
Both -> same visitor player, same audio, same timing server
FPP -> HA:32399 UDP (private LAN only)
```

## HA and UDM Pro

1. Install the FPP plugin first, then HA add-on. Confirm local listening and trusted HTTPS work. Give HA a fixed LAN IP.
2. In HA add-on configuration retain the working domain and certificate settings. Enable:
   ```yaml
   ssl: true
   https_port: 8443
   cellular_enabled: true
   public_https_port: 8444
   ```
   Restart. Check the log for the separate cellular HTTPS listener. A missing certificate disables HTTPS; an invalid public configuration may disable the public listener. Do not forward any WAN port until local checks pass.
3. Public DuckDNS must point at a publicly reachable WAN IPv4 address (not the HA private IP). Keep the existing local DNS record pointing at HA. If your ISP uses CGNAT/double NAT, the direct forward may not work. Do not disable the firewall to work around that.
4. Test the public listener first on LAN: open `https://yourname.duckdns.org:8444/` with local DNS. Confirm the player, music, WebSocket and calibration. Check the deny routes below.
5. In the router's port-forwarding screen, forward **WAN TCP 8443 → HA LAN IP TCP 8444**. Do not forward to internal 8443: that is the regular local interface. Never forward HA administration 8123, importer 8098, backend 8099, FPP HTTP 80 or relay 32399.
6. Turn Wi-Fi off and use `https://yourname.duckdns.org:8443/`. Use that URL in the QR sign. Test only while parked; check audio against the lights, reconnect, and play across songs.

## Restricted listener

Only the welcome/player, required scripts/config, next-song metadata, optional visitor status/start endpoints, eligible flat audio files and timing WebSocket are allowed. The public HTTP routes deny status, debug, QR and standalone microphone test pages. It blocks symlinks and directory listing, restricts WebSocket origins and request methods, rate-limits HTTP requests, caps active connections (32/source IP, 128 overall), limits each audio response to 256 KiB/s and bounds application-level WebSocket messages. The last limit also applies to LAN connections. HTTP range requests remain supported.

These are **basic protections**, not authentication, DRM, a full security audit or DDoS protection. Anyone who knows a permitted audio URL may download it. Only keep show music in the configured folder, obtain the necessary music rights, monitor upload bandwidth, and disable the WAN rule outside show hours. Shared mobile NAT can make per-IP limits affect multiple visitors. Music is prefetched in bursts, so bitrate × listeners is only an average, not a peak bandwidth estimate.

## Acceptance checklist before exposing to visitors

- [ ] Trusted certificate and correct local/public DNS, including Wi-Fi off.
- [ ] Restricted listener responds locally on 8444, correct WAN forward to 8444 (not 8443).
- [ ] Player HTML/scripts, audio, Range/206 and WebSocket work.
- [ ] From the restricted listener and later from cellular: `/status.html`, `/status.json`, `/debug/callbacks.json`, `/qr.html`, `/mic-test.html`, `/safari-probe.html`, `/safari-motion.html`, `/safari-video.html`, `/safari-flash-beat.html`, `/safari-video-test.mp4`, and an unknown path return 404; administration ports are not publicly reachable.
- [ ] Local status and HA setup still work for the host.
- [ ] Step 2 timing, manual trial/Undo/confirmation, several track changes, screen lock, reconnect, loss/recovery, and 15–20 minutes of playback.
- [ ] Check upload usage and limits with representative concurrency. Do not infer load capacity from a single phone.

## Field evidence

On December 5, 2026, a phone using cellular while wired to a PC produced 481.2 and 483.2 ms acoustic totals; the 483 ms trial was confirmed in sync by ear on 0.6.29. This verifies that particular listening/calibration setup, not the WAN mapping, all denied routes, wireless Android Auto, real CarPlay or long-run synchronization. See [release validation](22-release-validation.md).
