#!/bin/bash
# FPP asks every plugin "which callbacks do you support?" by running
# `callbacks.sh --list` at fppd start.  Printing "c++" tells fppd to dlopen
# libfpp-phone-sync.so (which registers itself as a MultiSyncPlugin).
# Without this file fppd never loads the library (found during the FPP 9.5 Docker demo).
for var in "$@"; do
    case $var in
        -l|--list) echo "c++"; exit 0 ;;
    esac
done
exit 0
