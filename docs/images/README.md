# Interface screenshots

## Current screenshots — render from source

Use real rendered HTML with synthetic show data, not redrawn UI. Browser emulation does not prove physical iOS or Android performance.

```bash
npm install --prefix demo
CHROME=/usr/bin/chromium node demo/import-shots.js
CHROME=/usr/bin/chromium node demo/visitor-shots.js
```

The admin capture uses the actual importer template and synthetic status. The visitor capture serves the packaged player and welcome page locally with mocked status and configuration, without an FPP server. Review each generated PNG before publishing it. Never include real PINs, visitor data or private network details.

Useful current views to publish: welcome choices, FM status, Android phone speaker, Android car Quick Auto-sync prompt, iPhone output/manual adjustment, Safari recommendation, visitor start-code entry, playlist selection/import results, and FPP connection.

## Historical references


The existing PNGs are simulated-browser captures from earlier releases; iPhone user-agent emulation does not establish Safari/iOS compatibility. The three old Auto-sync PNGs predate session-only calibration. They are retained as historical material, not current instructions.

- `music-import-reference.svg` and `autosync-trial-reference.svg`: historical illustrative references for the 0.6.27/0.6.29 interface, with synthetic example values.
- `quick-listen-reference.svg`, `quick-result-reference.svg`, `chrome-recommendation-reference.svg`: current 0.6.67 UI illustrations with synthetic timing, not rendered screenshots.
- `demo/readme-shots.js`: renders the real player/status/calibration UI using a simulated show and Chromium. Build the harness and test media first.
- `demo/import-shots.js`: renders the production importer HTML/CSS/JS with a local mock status response and synthetic playlist names. It never connects to FPP or HA.

From repository root:

```bash
tools/make-test-media.sh
make -C harness
npm install --prefix demo
# Set CHROME to your installed Chromium/Chrome binary if needed.
CHROME=/usr/bin/chromium node demo/import-shots.js
CHROME=/usr/bin/chromium node demo/readme-shots.js
```

Review the generated PNGs before committing them. Current reference illustrations are not screenshots; regenerated PNGs should be labeled simulated unless they are actual anonymized device captures.
