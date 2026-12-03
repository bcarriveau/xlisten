#!/bin/sh
# Home Assistant builds an add-on from its own folder only, so the server
# sources are vendored into phonesync/app/.  Run after changing src/, server/ or www/:  sh tools/sync-addon-sources.sh
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/.." && pwd); app="$root/phonesync/app"
rm -rf "$app"; mkdir -p "$app/src" "$app/server" "$app/www"
cp "$root"/src/SyncCore.cpp "$root"/src/SyncCore.h "$root"/src/MiniServer.cpp "$root"/src/MiniServer.h "$root"/src/Forward.h "$root"/src/Telemetry.h "$root"/src/RelayIn.h "$app/src/"
cp "$root"/server/phonesync-server.cpp "$root"/server/Makefile "$app/server/"
cp "$root"/www/* "$app/www/"
echo "vendored into $app"
