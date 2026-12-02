#!/usr/bin/with-contenv bashio
# shellcheck shell=bash
set -e

# Supervisor writes the add-on options to /data/options.json; reading it with
# jq (instead of the Supervisor API) also lets the image run outside HA for tests.
OPTS=/data/options.json
cfg() { jq -r --arg k "$1" '.[$k] // empty' "$OPTS"; }
cfg_true() { [ "$(jq -r --arg k "$1" '.[$k] // false' "$OPTS")" = "true" ]; }

MUSIC=$(cfg music_dir)
HTTP_PORT=$(cfg http_port)
HTTPS_PORT=$(cfg https_port)
CERT="/ssl/$(cfg certfile)"
KEY="/ssl/$(cfg keyfile)"

mkdir -p "$MUSIC" 2>/dev/null || true
if [ ! -d "$MUSIC" ]; then
  bashio::exit.nok "music_dir ${MUSIC} does not exist (use a folder under /media or /share)"
fi
bashio::log.info "Music folder: ${MUSIC} ($(find "$MUSIC" -maxdepth 1 -type f | wc -l) files)"

# The C++ server always speaks plain HTTP.  It is public on http_port when
# http_enabled, otherwise loopback-only behind nginx.
BIND=0.0.0.0
BACKEND_PORT="$HTTP_PORT"
if ! cfg_true http_enabled; then
  BIND=127.0.0.1
  BACKEND_PORT=18099
fi

ARGS=(--port "$BACKEND_PORT" --bind "$BIND" --www /opt/phonesync/www --music "$MUSIC"
      --relay-port "$(cfg relay_port)"
      --multisync-port "$(cfg multisync_port)"
      --global-offset-ms "$(cfg global_offset_ms)"
      --max-clients "$(cfg max_clients)")
cfg_true multisync_listen || ARGS+=(--no-multisync)

TLS=false
if cfg_true ssl; then
  if [ -f "$CERT" ] && [ -f "$KEY" ]; then
    TLS=true
  else
    bashio::log.warning "ssl is on but ${CERT} / ${KEY} not found - HTTPS disabled."
    bashio::log.warning "Install the Let's Encrypt or DuckDNS add-on (DNS-01) or put the files in /ssl."
    if ! cfg_true http_enabled; then
      bashio::log.warning "Falling back to HTTP on ${HTTP_PORT} so phones still work."
      BIND=0.0.0.0; BACKEND_PORT="$HTTP_PORT"
      ARGS[1]="$BACKEND_PORT"; ARGS[3]="$BIND"
    fi
  fi
elif ! cfg_true http_enabled; then
  bashio::log.warning "Both ssl and http_enabled are off - enabling HTTP on ${HTTP_PORT}."
  BIND=0.0.0.0; BACKEND_PORT="$HTTP_PORT"; ARGS[1]="$BACKEND_PORT"; ARGS[3]="$BIND"
fi

if [ "$TLS" = true ]; then
  sed -e "s|%%HTTPS_PORT%%|${HTTPS_PORT}|g" -e "s|%%CERT%%|${CERT}|g" \
      -e "s|%%KEY%%|${KEY}|g" -e "s|%%BACKEND%%|127.0.0.1:${BACKEND_PORT}|g" \
      /etc/phonesync/nginx.conf.tmpl > /etc/nginx/nginx.conf
  nginx -t -q
  nginx
  bashio::log.info "HTTPS on :${HTTPS_PORT} (player + wss /ws) using ${CERT}"
  # Let's Encrypt/DuckDNS renew in place every ~60 days: reload when the cert changes.
  (
    last=$(stat -c %Y "$CERT" 2>/dev/null || echo 0)
    while sleep 3600; do
      now=$(stat -c %Y "$CERT" 2>/dev/null || echo 0)
      if [ "$now" != "$last" ]; then
        last=$now; bashio::log.info "Certificate changed - reloading nginx"; nginx -s reload || true
      fi
    done
  ) &
fi
[ "$BIND" = 0.0.0.0 ] && bashio::log.info "HTTP on :${BACKEND_PORT}"

exec /usr/local/bin/phonesync-server "${ARGS[@]}"
