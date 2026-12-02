# Home Assistant add-on repository

`phonesync/` is the FPP Phone Sync add-on. See `phonesync/DOCS.md`.

`phonesync/app/` is a vendored copy of `../src`, `../server` and `../www`, because HA builds from the add-on folder
alone. After changing those, run `./sync-sources.sh` (the test `test/addon-sources-in-sync.sh` checks this).

Local test outside HA (amd64):
```
cd phonesync && docker build --build-arg BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.20 -t phonesync-addon:test .
docker run --rm --network host -v $PWD/test-data:/data -v $PWD/test-ssl:/ssl:ro -v $PWD/test-media:/media:ro phonesync-addon:test
```
(`/data/options.json` holds the options, as the Supervisor would write them.)
