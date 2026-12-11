# xListen interface screenshots

These screenshots use the actual 0.7.14 packaged interface, rendered in Chromium with simulated FPP, visitor and administration responses. The mobile browser identities are emulated; they do not demonstrate actual iPhone/Android audio accuracy. Network addresses, codes, station and import data are examples. No calibration result is fabricated.

## Visitors

| Welcome | FM radio |
|---|---|
| <img src="current/visitor-welcome.png" width="300" alt="Listening method choices"> | <img src="current/visitor-fm.png" width="300" alt="FM frequency and active show"> |

| Android phone speaker | Android Quick Auto-sync |
|---|---|
| <img src="current/android-phone.png" width="300" alt="Phone speaker and automatic timing"> | <img src="current/android-quick-autosync.png" width="300" alt="Quick Auto-sync prompt"> |

[Android car controls](current/android-car-controls.png) · [Chrome recommendation](current/android-browser-recommendation.png)

| iPhone car output | Safari recommendation |
|---|---|
| <img src="current/iphone-car-controls.png" width="300" alt="iPhone car audio and timing controls"> | <img src="current/iphone-safari-recommendation.png" width="300" alt="Safari recommendation"> |

[Manual timing controls](current/iphone-manual-timing.png) · [Visitor Start Show](current/visitor-start-code.png)

## Show owners

[Full admin interface](current/admin-setup.png) · [Playlist selection](current/admin-playlists.png)

![Import results](current/admin-import-complete.png)

![Visitor access codes](current/admin-visitor-codes.png)

![FPP connection](current/admin-fpp-connection.png)

## Regenerate

Run from repository root:

    npm install --prefix demo
    CHROME=/usr/bin/google-chrome node demo/docs-shots.js

The screenshot-only GitHub Actions workflow also runs on explicit request. Historical screenshots and reference SVGs remain in this directory for archival purposes; they are not current instructions.
