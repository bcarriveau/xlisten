# xListen interface screenshots

The actual xListen 0.7.14 interface, rendered in Chromium with simulated FPP, visitor and administration responses. Mobile browser identities are emulated, not physical-device audio tests. All addresses, access codes, FM frequencies and import results shown are examples.

## 1. Choose how to listen

| Welcome | FM radio |
|---|---|
| <img src="current/visitor-welcome.png" width="300" alt="Choose FM radio, car audio or phone speaker"> | <img src="current/visitor-fm.png" width="300" alt="FM station and show status"> |

## 2. Android

| Phone speaker | Quick Auto-sync |
|---|---|
| <img src="current/android-phone.png" width="300" alt="Android phone speaker player"> | <img src="current/android-quick-autosync.png" width="300" alt="Quick Auto-sync prompt"> |

| Car audio controls | Chrome recommendation |
|---|---|
| <img src="current/android-car-controls.png" width="300" alt="Android car audio timing controls"> | <img src="current/android-browser-recommendation.png" width="300" alt="Open in Google Chrome recommendation"> |

## 3. iPhone and iPad

| Car audio controls | Safari recommendation |
|---|---|
| <img src="current/iphone-car-controls.png" width="300" alt="iPhone output selection and timing controls"> | <img src="current/iphone-safari-recommendation.png" width="300" alt="Safari browser recommendation"> |

### Manual timing

<img src="current/iphone-manual-timing.png" width="360" alt="iPhone manual timing adjustment">

## 4. Let authorized visitors start your show

The show owner can generate multiple individually revocable eight-hour codes in Home Assistant. Visitors enter their code to request the configured FPP playlist or command preset when the show is eligible to start.

### Visitor code entry

<img src="current/visitor-start-code.png" width="360" alt="Visitor Start the Show access code entry">

### Owner code management

<img src="current/admin-visitor-codes.png" width="700" alt="Generate, label and revoke visitor access codes">

## 5. Home Assistant administration

### Select FPP playlists to import

<img src="current/admin-playlists.png" width="700" alt="Select FPP playlists and import their music">

### Completed music import

<img src="current/admin-import-complete.png" width="700" alt="Import totals and per-file results">

### Live FPP connection

<img src="current/admin-fpp-connection.png" width="700" alt="FPP relay status, timing source, listeners and playback">

### Complete setup page

<img src="current/admin-setup.png" width="700" alt="Full Home Assistant xListen administration interface">

## Regenerate

Run from the repository root:

    npm install --prefix demo
    CHROME=/usr/bin/google-chrome node demo/docs-shots.js

The screenshot-only GitHub Actions workflow can also be run on request. Historical screenshots and reference SVGs remain available in this directory for archival purposes.
