#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
source "$root/phonesync/rootfs/usr/local/bin/xlisten-lifecycle.sh"
bash -n "$root/phonesync/rootfs/run.sh"
[[ $(xl_nginx_budget 1024) == 960 ]]
[[ $(xl_nginx_budget 8192) == 4096 ]]
[[ $(xl_nginx_budget unlimited) == 4096 ]]
[[ $(xl_nginx_budget 128) == 64 ]]
if xl_nginx_budget 64; then echo "invalid limit accepted"; exit 1; fi
if xl_nginx_budget invalid; then echo "invalid limit accepted"; exit 1; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Real child processes catch the intended signals and release their resources.
python3 -c 'import signal,sys,time,pathlib
p=pathlib.Path(sys.argv[1])
def stop(sig,frame):
    p.with_suffix(".stopped").write_text(str(sig))
    sys.exit(0)
signal.signal(signal.SIGQUIT,stop)
p.write_text("ready")
while True: time.sleep(.1)' "$tmp/nginx" & NGINX_PID=$!
python3 -c 'import signal,sys,time,pathlib
p=pathlib.Path(sys.argv[1])
def stop(sig,frame):
    p.with_suffix(".stopped").write_text(str(sig))
    sys.exit(0)
signal.signal(signal.SIGTERM,stop)
p.write_text("ready")
while True: time.sleep(.1)' "$tmp/backend" & BACKEND_PID=$!
for ((i=0;i<50;i++)); do
  if [[ -f $tmp/nginx && -f $tmp/backend ]]; then break; fi
  sleep .1
done
[[ -f $tmp/nginx && -f $tmp/backend ]]
xl_cleanup
[[ $(cat "$tmp/nginx.stopped") == 3 ]]
[[ $(cat "$tmp/backend.stopped") == 15 ]]
! kill -0 "$NGINX_PID" 2>/dev/null
! kill -0 "$BACKEND_PID" 2>/dev/null
rm -rf "$tmp"
echo "nginx descriptor budget and owned-child shutdown: PASS"
