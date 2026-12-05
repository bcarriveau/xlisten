# 4. Building and testing

> Current verification status and the merge checklist: [doc 22](22-release-validation.md). The historical commands/results below remain useful. For the preview also run `python3 test/addon-repo-check.py`, `python3 test/playlist-import-test.py`, `sh test/addon-sources-in-sync.sh` and the four JavaScript regression suites listed in doc 22. Run the [WAN checks](21-cellular-access.md) separately from synchronization tests. Screenshots: [regeneration instructions](images/README.md).

```bash
# deps (Debian/Ubuntu dev box): only a C++17 compiler, Node 22+ (global WebSocket), ffmpeg for test audio
sudo apt-get install build-essential ffmpeg
tools/make-test-media.sh                 # harness/media/music/song-{a,b,c}.mp3 with 1 s clicks
make -C harness                          # fpp-sim (FPP 10+ API shape) and fpp-sim-9 (FPP 9.5 shape)

node test/headless-sync-test.js --sim harness/fpp-sim     # ~50 s end-to-end
node test/headless-sync-test.js --sim harness/fpp-sim-9
node test/stress-clients.js 300                           # fan-out + parallel downloads

# Compile the real plugin against FPP source trees (header-level check; no libfpp needed):
git clone --depth 1 --branch 9.5.3 https://github.com/FalconChristmas/fpp.git /tmp/fpp95
git clone --depth 1 https://github.com/FalconChristmas/fpp.git /tmp/fpp
make SRCDIR=/tmp/fpp95/src src/FPPPhoneSync.o src/SyncCore.o src/MiniServer.o && make clean
make SRCDIR=/tmp/fpp/src   src/FPPPhoneSync.o src/SyncCore.o src/MiniServer.o
```

Manual browser check: run `harness/fpp-sim --config <file with Port = "8099"> --media harness/media --repo .`, then open
`http://<box-ip>:8099/` on two phones. The clicks should line up. `qr.html` makes the sign.

Against a real FPP without installing anything (FPP as player, this box as a fake remote): enable MultiSync multicast on
FPP, copy its music folder into `harness/media/music`, and run `harness/fpp-sim --scenario udp ...`. Or test with no FPP at
all: `python3 tools/fake-multisync-sender.py --dest 127.0.0.1`.

## What the end-to-end test does
`harness/fpp-sim` runs the real plugin code and feeds a scripted show into the MultiSyncPlugin callbacks:
- song-a (media callbacks every 25 ms ±4 ms, ±2 ms position noise, +300 ppm media clock skew)
- a jump to 40 s, a 3 s pause with no callbacks, then resume
- stop, a 1.5 s gap, song-b
- a sequence-only song-c.fseq (per-frame sequence callbacks, audio found by basename)

Three simulated phones run the real `sync-engine.js` against a `VirtualAudio` (drift, seek latency, optional coarse
`currentTime`) over a simulated Wi-Fi link (delay plus jitter, order-preserving):
- A: from the start, +80 ppm, 60–150 ms seeks, 8–28 ms link
- B: joins mid-song at 6 s, −250 ppm, 150–400 ms seeks, 20 ms-quantized `currentTime` + noise, 25–85 ms link
- C: loses Wi-Fi for 3 s at t = 28 s

Error = speaker position − ground truth. "Settled" means 6 s after any disturbance (track change, jump, pause, join,
reconnect, or this phone's own seek). Pass thresholds: A and C p95 < 20 ms, max < 40 ms. B p95 < 40 ms, max < 90 ms.
B's quantized `currentTime` hides up to about 10 ms of bias that no controller can see.
