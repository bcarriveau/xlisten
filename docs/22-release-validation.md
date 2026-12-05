# 22. Release validation and merge checklist — 0.6.29

As of December 5, 2026. Development branch: `playlist-import-preview`. FPP plugin 0.5.0; HA add-on and standalone server 0.6.29. The maintainer decides when to merge into the repository's default branch. This is a development preview, not a production certification.

| Item | Evidence / outstanding work |
|---|---|
| FPP first, HA relay/player | Real show setup in use. |
| Music import | 0.6.25 field result: 14 copied, 0 updated, 0 unchanged, 0 already on HA; names with spaces and M4A worked. |
| Import UI | 0.6.27 themed page, simulated polling/counts/complete/error/warning checks passed. Verify actual HA appearance and packaging. |
| Repeat import | Not yet reported: run same selection again without deleting; expect no new imports or replacements if source unchanged. |
| Update/ownership/idle guards | Code and test fixtures exist; verify changed source, manual file preservation, interruption when FPP starts, unsupported/nested entries. Python importer suite was not confirmed run on final checkout. |
| Android Auto acoustic calibration | Prior real vehicle listening tests successful by ear; exact latency varies by setup. |
| Cellular | 0.6.29 wired-to-PC test: 483 ms trial confirmed audible sync. |
| Restricted public server | Isolated nginx configuration was tested locally; complete HA build, actual router mapping and external denial checks still need confirmation. |
| JS regression | Four mocked suites passed for 0.6.29 (session policy, diagnostics, low claim, Step 1/2 UI). Not physical browser verification. |
| Wireless Android Auto | Pending real vehicle. |
| iPhone, CarPlay | Pending real device. |
| Locked screen, extended cellular drift, track transitions | Pending on target hardware. |
| Current screenshots | New reference illustrations and screenshot regeneration tooling; historical PNGs retained until fresh real browser captures are generated. |

## Before merging

- Review the branch diff against the default branch. Do not import unrelated changes or overwrite running configuration/music.
- Confirm both copies of the web player and server sources match (`sh test/addon-sources-in-sync.sh`).
- Run packaging and importer checks: `python3 test/addon-repo-check.py`, `python3 test/playlist-import-test.py`.
- Run the JS tests below and rebuild the add-on on the target architecture.
- Verify local-only configuration remains default and optional cellular access fails safely. Follow [doc 21](21-cellular-access.md) before enabling the WAN rule for public visitors.
- Keep the FPP plugin version/install order distinct from HA. Do not advertise iOS or wireless car support as physically verified.
- After merging, users of the normal HA repository URL will receive the newer version via the HA app store; users testing the branch should stop their preview app before starting another copy. Keep `/media/phonesync`.

```bash
node test/session-calibration-test.js
node test/latency-diagnostic-test.js
node test/low-claim-calibration-test.js
node test/step1-status-test.js
```

## Next field tests

Use Safari/default engine on an iPhone, then test Bluetooth, wired CarPlay, wireless CarPlay over cellular, screen lock and track changes. On Android, test wireless Android Auto over cellular in a real vehicle. For both platforms, record route, network, browser/device, calibration Details, timing log and audible comparison against the lights. Preserve the speaker baseline for a fixed audio configuration; repeat Step 2 after refresh or reconnect. No additional adjustments should be made while driving.

## Future enhancement — looping pre-show calibration sequence

Planned, not implemented (December 5, 2026). Create an xLights sequence with matching audio and run it on a repeating FPP pre-show playlist before the main show. Give visitors time to scan the QR code, start listening, and complete Auto-sync Steps 1 and 2 while parked.

- Use mostly static lighting with an easy-to-see prop pulse synchronized to a distinct drumbeat or other repeatable audio marker, so visitors can check and fine-tune timing against the lights.
- Include the sequence's audio in the normal xListen music import/storage workflow.
- Keep the setup loop running until the main show starts. Verify the transition into the main playlist retains the session's confirmed timing without requiring recalibration or manual restart.
- Keep this optional and separate from normal calibration and playback. Finish Android and Apple browser compatibility work first; sequence duration, music, props and exact scheduling remain to be decided.

## Screenshots

See [image provenance and regeneration](images/README.md). Do not publish actual visitor names, public addresses, tokens or private diagnostic information in screenshots. The reference SVGs are illustrations, not evidence of successful real-device testing.
