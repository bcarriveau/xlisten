#!/bin/bash
# Sourced by run.sh; only signal child processes launched by this instance.
NGINX_PID=
BACKEND_PID=
CERT_PID=
ADMIN_PID=
NEXT_PID=

xl_nginx_budget() {
  local limit=$1
  if [[ $limit == unlimited ]]; then echo 4096; return; fi
  [[ $limit =~ ^[0-9]+$ ]] && (( limit >= 128 )) || return 1
  local budget=$((limit - 64))
  (( budget > 4096 )) && budget=4096
  echo "$budget"
}

xl_cleanup() {
  local rc=$? pid i alive
  trap - EXIT
  trap '' TERM INT
  # QUIT closes nginx's listening sockets and lets workers drain briefly.
  if [[ -n $NGINX_PID ]]; then kill -QUIT "$NGINX_PID" 2>/dev/null || true; fi
  for pid in "$CERT_PID" "$ADMIN_PID" "$NEXT_PID" "$BACKEND_PID"; do
    if [[ -n $pid ]]; then kill -TERM "$pid" 2>/dev/null || true; fi
  done
  for ((i=0;i<50;i++)); do
    alive=false
    for pid in "$NGINX_PID" "$CERT_PID" "$ADMIN_PID" "$NEXT_PID" "$BACKEND_PID"; do
      if [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null; then alive=true; fi
    done
    [[ $alive == true ]] || break
    sleep 0.1
  done
  # A hung child must not delay the next add-on start indefinitely.
  for pid in "$NGINX_PID" "$CERT_PID" "$ADMIN_PID" "$NEXT_PID" "$BACKEND_PID"; do
    if [[ -n $pid ]]; then
      if kill -0 "$pid" 2>/dev/null; then kill -TERM "$pid" 2>/dev/null || true; fi
    fi
  done
  sleep 0.2
  for pid in "$NGINX_PID" "$CERT_PID" "$ADMIN_PID" "$NEXT_PID" "$BACKEND_PID"; do
    if [[ -n $pid ]]; then
      if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
      wait "$pid" 2>/dev/null || true
    fi
  done
  return "$rc"
}
