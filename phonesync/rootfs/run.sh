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
DOMAIN=$(cfg domain)
PUBLIC_PORT=$(cfg public_https_port)
PUBLIC_PORT=${PUBLIC_PORT:-8444}
CFG_JSON=/opt/phonesync/www/config.json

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

# /config.json (served next to the player): tells the page whether a secure link exists and what it is, so a visitor on
# plain http can be sent to it, and the status page can show the certificate state.  No secrets in it.
write_config() {
  local names="" notafter="" days="" url="" dom="" okc=true msg="" end now
  if [ "$TLS" = true ]; then
    names=$(openssl x509 -in "$CERT" -noout -ext subjectAltName 2>/dev/null | grep -o 'DNS:[^, ]*' | sed 's/^DNS://' | paste -sd, -)
    [ -n "$names" ] || names=$(openssl x509 -in "$CERT" -noout -subject 2>/dev/null | sed -n 's|.*CN *= *\([^,/]*\).*|\1|p')
    notafter=$(openssl x509 -in "$CERT" -noout -enddate 2>/dev/null | cut -d= -f2)
    end=$(date -u -D '%b %e %H:%M:%S %Y GMT' -d "$notafter" +%s 2>/dev/null || true); now=$(date -u +%s)
    [ -n "$end" ] && days=$(( (end - now) / 86400 ))
    dom="$DOMAIN"
    [ -n "$dom" ] || dom=$(printf '%s' "$names" | tr ',' '\n' | grep -v '^\*' | head -n1)
    if [ -n "$dom" ]; then
      url="https://${dom}"; [ "$HTTPS_PORT" = 443 ] || url="${url}:${HTTPS_PORT}"
      case ",${names}," in *",${dom},"*) ;; *",*.${dom#*.},"*) ;; *) okc=false; msg="the certificate is for ${names:-an unknown name}, not ${dom}" ;; esac
    else okc=false; msg="could not read a name from the certificate; set the add-on option domain"; fi
    if ! openssl x509 -in "$CERT" -noout -checkend 0 >/dev/null 2>&1; then okc=false; msg="the certificate has expired"
    elif ! openssl x509 -in "$CERT" -noout -checkend 1209600 >/dev/null 2>&1; then msg="${msg:+$msg; }the certificate expires in under 14 days (is the DuckDNS app running and online?)"; fi
  fi
  jq -n --arg v "0.6.0" --arg fm "$(cfg fm_frequency)" --argjson next "$(jq -r 'if .next_song_preload == false then false else true end' "$OPTS")" --argjson tls "$TLS" --arg url "$url" --arg dom "$dom" --arg names "$names" --arg na "$notafter" --arg days "$days" --argjson ok "$okc" --arg msg "$msg" --argjson port "${HTTPS_PORT:-0}" \
    '{version:$v, fmFrequency:$fm, nextSongEnabled:$next, tls:$tls, httpsUrl:$url, domain:$dom, httpsPort:$port, certNames:($names|split(",")|map(select(.!=""))), certNotAfter:$na, certDaysLeft:(if $days=="" then null else ($days|tonumber) end), certOk:$ok, certMessage:$msg}' \
    > "${CFG_JSON}.tmp" && mv "${CFG_JSON}.tmp" "$CFG_JSON" || true
  if [ -n "$msg" ] && [ "${1:-}" != quiet ]; then bashio::log.warning "HTTPS: $msg"; fi
}
write_config

if [ "$TLS" = true ]; then
  sed -e "s|%%HTTPS_PORT%%|${HTTPS_PORT}|g" -e "s|%%CERT%%|${CERT}|g" \
      -e "s|%%KEY%%|${KEY}|g" -e "s|%%BACKEND%%|127.0.0.1:${BACKEND_PORT}|g" \
      /etc/phonesync/nginx.conf.tmpl > /etc/nginx/nginx.conf
  # Separate listener: public WAN traffic must NEVER be forwarded to the local HTTPS port.
  : > /etc/nginx/xlisten-public.conf
  if cfg_true cellular_enabled; then
    if python3 /usr/local/bin/render-public-nginx.py /etc/phonesync/nginx-public.conf.tmpl /etc/nginx/xlisten-public.conf "$PUBLIC_PORT" "$HTTPS_PORT" "$BACKEND_PORT" "$CERT" "$KEY" "$MUSIC"; then
      bashio::log.info "Cellular visitor HTTPS on :${PUBLIC_PORT}; forward WAN TCP ${HTTPS_PORT} to this port ONLY."
    else
      : > /etc/nginx/xlisten-public.conf
      bashio::log.warning "Cellular listener disabled: invalid configuration. Local playback remains available."
    fi
  fi
  nginx -t -q
  nginx
  bashio::log.info "HTTPS on :${HTTPS_PORT} (player + wss /ws) using ${CERT}"
  bashio::log.info "Secure link for phones (needed for Auto-sync): $(jq -r .httpsUrl "$CFG_JSON")/"
  # Let's Encrypt/DuckDNS renew in place every ~60 days: reload when the cert changes.
  (
    last=$(stat -c %Y "$CERT" 2>/dev/null || echo 0)
    while sleep 3600; do
      now=$(stat -c %Y "$CERT" 2>/dev/null || echo 0)
      if [ "$now" != "$last" ]; then
        last=$now; bashio::log.info "Certificate changed - reloading nginx"; nginx -s reload || true
      fi
      write_config quiet
    done
  ) &
fi
[ "$BIND" = 0.0.0.0 ] && bashio::log.info "HTTP on :${BACKEND_PORT}"

[ -n "${SUPERVISOR_TOKEN:-}" ] && XL_BACKEND_PORT="$BACKEND_PORT" python3 /usr/local/bin/playlist-import.py &
python3 /usr/local/bin/next-song.py &
exec /usr/local/bin/phonesync-server "${ARGS[@]}"
