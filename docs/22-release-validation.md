# 22. Release validation — 0.7.12 release candidate

December 8, 2026. Candidate branch `safari-quick-autosync`; master remains 0.6.67. FPP plugin version remains 0.5.0. Stable HA identity is retained in the candidate metadata for eventual promotion. This is not a stable release or production certification.

Reported independent review of 0.7.11: trial merge passed 11 of 12 CI checks, simulated FPP → HA playback with song changes and Wi-Fi drop, iPhone handoff and visitor output controls, visitor codes and next-song tests. Remaining Firefox assertion expected the old iPhone default; 0.7.12 updates it. Android Preview's newer quiet-car trial is not imported. No further chirp or motion experiments are release gates.

## Required real-show acceptance before merging

- [ ] Two consecutive songs on actual CarPlay with the iPhone locked; no unexpected audio gap or loss of synchronization.
- [ ] Android car audio Quick Auto-sync, check lights and confirm; Android phone-speaker Listen and Start Show without Auto-sync prompt.
- [ ] QR welcome → FM station/status (no phone stream) and optional Start Show with a valid code; verify disabled/invalid-code behavior.
- [ ] Live HA update, source parity and full regression suite; if cellular enabled, check public allowlist and deny routes from WAN.

Do not merge until the maintainer accepts the results. Prior release evidence follows for historical context.

---

# 22. Release validation — 0.6.67

December 6, 2026. FPP plugin 0.5.0; Home Assistant add-on/standalone server 0.6.67. Android development branch: android-context-recovery. The maintainer authorized promotion to master. This is not a production certification.

| Item | Evidence / outstanding work |
|---|---|
| Android Chrome Quick Auto-sync | 0.6.64 310 ms applied while idle, confirmed by ear during playback. 0.6.66 measured 309.0/309.1 ms; trial offered when browser estimate was near correct. |
| Controller regressions | 0.6.67 GitHub Actions run 47720220474 completed successfully, including source parity. |
| New UI / Stop and Listen | Actual-handler and placement regression checks passed; physical retention and Chrome intent handoff still need testing. |
| FPP and HA | Existing real show setup; music import copied 14 files including M4A and spaces. Repeat/ownership/interruption checks pending on target installation. |
| Cellular | Earlier 0.6.29 wired-to-PC 483 ms trial confirmed by ear. WAN route/denial acceptance still required. |
| Safari, iPhone, CarPlay | Physical testing pending; standard player/manual timing retained. Dedicated development branch planned. |
| Android Auto | Earlier real vehicle tests; wireless and extended drift validation still pending. |
| Screenshots | Updated UI reference illustrations; new actual rendered browser screenshots pending regeneration. |

Preserve FPP-first installation, music and configuration. Normal HA URL follows master; stop preview before starting stable. Rebuild on target architecture. No claim of universal Bluetooth, CarPlay or end-to-end acoustic accuracy.

## Future enhancement — looping pre-show calibration sequence

Planned, not implemented (December 5, 2026). Create an xLights sequence with matching audio and run it on a repeating FPP pre-show playlist before the main show. Give visitors time to scan the QR code, start listening, and complete Quick Auto-sync (or precision calibration if needed) while parked.

- Use mostly static lighting with an easy-to-see prop pulse synchronized to a distinct drumbeat or other repeatable audio marker, so visitors can check and fine-tune timing against the lights.
- Include the sequence's audio in the normal xListen music import/storage workflow.
- Keep the setup loop running until the main show starts. Verify the transition into the main playlist retains the session's confirmed timing without requiring recalibration or manual restart.
- Keep this optional and separate from normal calibration and playback. Finish Android and Apple browser compatibility work first; sequence duration, music, props and exact scheduling remain to be decided.

## Screenshots

See [image provenance and regeneration](images/README.md). Do not publish actual visitor names, public addresses, tokens or private diagnostic information in screenshots. The reference SVGs are illustrations, not evidence of successful real-device testing.
