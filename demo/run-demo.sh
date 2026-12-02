#!/bin/bash
# One-command demo: real FPP 9.5.3 fppd in Docker + this plugin + headless Chrome phones.
# Usage (from anywhere):  demo/run-demo.sh
# Optional: DEMO_SECONDS=130  IMAGE=fpp95-demo
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/demo"
IMAGE="${IMAGE:-fpp95-demo}"
SECONDS_N="${DEMO_SECONDS:-130}"
NAME="${CONTAINER:-fpp95}"
FPP_HTTP="${FPP_HTTP:-http://127.0.0.1:8080}"
PLUGIN="${PLUGIN:-http://127.0.0.1:8099}"

docker_cmd() {
  if docker info >/dev/null 2>&1; then docker "$@";
  elif sudo -n docker info >/dev/null 2>&1; then sudo docker "$@";
  else echo "Docker is not running (and sudo docker failed). Start dockerd and retry." >&2; exit 1; fi
}

need() { command -v "$1" >/dev/null || { echo "need $1 on PATH" >&2; exit 1; }; }
need curl; need node; need python3; need ffmpeg; need git
CHROME="${CHROME:-$(command -v google-chrome || command -v chromium || true)}"
[[ -n "$CHROME" ]] || { echo "need google-chrome or chromium" >&2; exit 1; }

# --- image ---
if ! docker_cmd image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "Building $IMAGE (FPP 9.5.3). First time takes several minutes."
  SRC="${FPP_SRC:-$DEMO/.fpp-9.5.3}"
  if [[ ! -d "$SRC/.git" ]]; then
    git clone --depth 1 --branch 9.5.3 https://github.com/FalconChristmas/fpp "$SRC"
  fi
  cp "$DEMO/docker/Dockerfile.fpp95" "$SRC/Docker/Dockerfile.demo"
  docker_cmd build -t "$IMAGE" -f "$SRC/Docker/Dockerfile.demo" \
    --build-arg FPPBRANCH=9.5.3 --build-arg EXTRA_INSTALL_FLAG=--skip-clone "$SRC"
fi

# --- container ---
if docker_cmd ps -a --format '{{.Names}}' | grep -qx "$NAME"; then
  docker_cmd start "$NAME" >/dev/null
else
  docker_cmd run -d --name "$NAME" --hostname fpp-demo \
    --cap-add SYS_NICE --cap-add SYS_PTRACE \
    -p 8080:80 -p 8099:8099 -p 32322:32322 "$IMAGE" >/dev/null
fi
echo "Waiting for fppd..."
for i in $(seq 1 30); do
  curl -sf "$FPP_HTTP/api/fppd/status" >/dev/null && break
  sleep 1
  [[ $i -eq 30 ]] && { echo "fppd did not come up"; docker_cmd logs --tail 40 "$NAME"; exit 1; }
done

# --- plugin + media + settings ---
docker_cmd exec "$NAME" mkdir -p /home/fpp/media/plugins/fpp-phone-sync
tar -C "$ROOT" --exclude=node_modules --exclude=.git --exclude='demo/node_modules' \
    --exclude='*.o' --exclude='harness/fpp-sim' --exclude='harness/fpp-sim-9' \
    -cf - . | docker_cmd exec -i "$NAME" tar -xf - -C /home/fpp/media/plugins/fpp-phone-sync
docker_cmd exec "$NAME" bash -lc 'chown -R fpp:fpp /home/fpp/media/plugins/fpp-phone-sync; chmod +x /home/fpp/media/plugins/fpp-phone-sync/callbacks.sh; cd /home/fpp/media/plugins/fpp-phone-sync && ./scripts/fpp_install.sh'

python3 "$DEMO/make-demo-media.py" /tmp/fpp-phone-sync-demo-media
tar -C /tmp/fpp-phone-sync-demo-media -cf - . | docker_cmd exec -i "$NAME" tar -xf - -C /home/fpp/media
docker_cmd exec "$NAME" chown -R fpp:fpp /home/fpp/media/music /home/fpp/media/sequences /home/fpp/media/playlists

curl -sf -X PUT -H 'Content-Type: text/plain' -d 1 "$FPP_HTTP/api/settings/MultiSyncEnabled" >/dev/null
curl -sf -X PUT -H 'Content-Type: text/plain' -d 1 "$FPP_HTTP/api/settings/initialSetup-02" >/dev/null || true

# Docker has no ALSA device: SDL must use the dummy driver or media will not start.
# (A real Pi has audio hardware; do not set this there.)
echo "Restarting fppd with SDL_AUDIODRIVER=dummy (Docker only)..."
docker_cmd exec "$NAME" bash -lc 'pkill -x fppd || true; sleep 2; SDL_AUDIODRIVER=dummy /opt/fpp/scripts/fppd_start' >/dev/null
for i in $(seq 1 20); do curl -sf "$PLUGIN/status.json" >/dev/null && break; sleep 0.5; done
curl -sf "$FPP_HTTP/api/command/Start%20Playlist/phonesync-demo/true/false" >/dev/null || \
  curl -sf "$FPP_HTTP/api/playlist/phonesync-demo/start" >/dev/null
sleep 2

# --- measure ---
if [[ ! -d "$DEMO/node_modules/playwright-core" ]]; then
  (cd "$DEMO" && npm install --no-audit --no-fund)
fi
mkdir -p "$DEMO/results"
echo "Measuring for ${SECONDS_N}s..."
CHROME="$CHROME" node "$DEMO/measure.js" --fpp "$FPP_HTTP" --plugin "$PLUGIN" --out "$DEMO/results" --shots "$DEMO" --seconds "$SECONDS_N" --chrome "$CHROME"
python3 "$DEMO/plot.py"
echo
echo "Done. Results: $DEMO/results/summary.json"
echo "Chart:         $DEMO/sync-error.png"
echo "Screenshots:   $DEMO/screenshot-player.png"
echo "               $DEMO/screenshot-plugin-status.png"
echo "               $DEMO/screenshot-plugin-status-in-fpp-ui.png"
echo "Player:        $PLUGIN/   FPP UI: $FPP_HTTP/"
