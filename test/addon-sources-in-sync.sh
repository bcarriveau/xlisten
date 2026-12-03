#!/bin/sh
# Fails if ha-addon/phonesync/app is stale compared with src/, server/, www/.
set -e
root=$(cd "$(dirname "$0")/.." && pwd); app="$root/ha-addon/phonesync/app"; rc=0
for f in SyncCore.cpp SyncCore.h MiniServer.cpp MiniServer.h Forward.h Telemetry.h RelayIn.h; do cmp -s "$root/src/$f" "$app/src/$f" || { echo "stale: src/$f"; rc=1; }; done
for f in phonesync-server.cpp Makefile; do cmp -s "$root/server/$f" "$app/server/$f" || { echo "stale: server/$f"; rc=1; }; done
for f in "$root"/www/*; do cmp -s "$f" "$app/www/$(basename "$f")" || { echo "stale: www/$(basename "$f")"; rc=1; }; done
[ $rc = 0 ] && echo "add-on sources in sync" || echo "run ha-addon/sync-sources.sh"
exit $rc
