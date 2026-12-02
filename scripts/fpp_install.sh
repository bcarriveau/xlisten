#!/bin/bash
# xlisten install: build the plugin against this FPP's own source tree
# (/opt/fpp/src), which is what makes one source tree work on FPP 9.5 and 10+:
# the compiler picks the matching plugin API (see src/FPPPhoneSync.cpp).
set -e
BASEDIR=$(dirname "$0")
cd "$BASEDIR/.."
make "SRCDIR=${SRCDIR:-/opt/fpp/src}"

. "${FPPDIR:-/opt/fpp}/scripts/common"
# FPP 10+ (plugin API >= 6) loads a plugin that declares unload support right
# after install. FPP 9.x only loads C++ plugins when fppd starts.
# If someone previously saved settings under the old plugin folder name, carry them over.
if [ -f "$CFGDIR/plugin.fpp-phone-sync" ] && [ ! -f "$CFGDIR/plugin.xlisten" ]; then
    cp "$CFGDIR/plugin.fpp-phone-sync" "$CFGDIR/plugin.xlisten"
fi

if ! grep -q "define FPP_PLUGIN_API_VERSION" "${SRCDIR:-/opt/fpp/src}/Plugin.h" 2>/dev/null; then
    setSetting restartFlag 1
fi
