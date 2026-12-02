#!/bin/bash
# xlisten uninstall. fppd still has our library loaded on FPP 9.x;
# ask for a restart so the port is released.
. "${FPPDIR:-/opt/fpp}/scripts/common"
setSetting restartFlag 1
# Settings (config/plugin.xlisten) are kept, like most plugins do.
