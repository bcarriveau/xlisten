## 0.7.25 — Visitor Activity in admin

- View the latest 200 dispatched visitor Start Show, End Show and Skip Song requests in authenticated HA setup, including date/time, code label, non-secret key reference and whether FPP acknowledged the command. Automatically updates without a page refresh.
- Keep activity in private add-on data across restarts and code expiry/revocation. Clear the history separately from access codes. No PINs, IP addresses or rejected code guesses are recorded; no new visitor endpoints or changes to timing or permissions.

## 0.7.24 — Automatically re-arm Start Show

- Restore the Start Show form when FPP becomes eligible again after a natural ending or graceful stop, without reloading the page or losing the listener's timing. Show the disabled form and remaining start cooldown when appropriate.
- Recover status polling after temporary endpoint errors, stalled requests, screen unlock, returning to the tab, and reconnecting. Keep all original code and FPP eligibility checks.

## 0.7.23 — Visitor Skip Song

- Optional blue **Skip Song** control on phone, car/Bluetooth and FM pages, independent of End Show. The confirmation names the next song, warns that skipping affects everyone and cannot be undone, and requires the original show-start code.
- Match the exact visitor-started FPP run and currently playing song; reject stale confirmations, unsafe transitions, duplicate requests and expired/revoked codes. Only adjacent fixed music in the main playlist is eligible. No changes to audio timing or calibration.

## 0.7.22 — End Show with the original access code

- End Show is available on FM, phone speaker and car/Bluetooth pages during an eligible visitor-started show, even while listening. A styled confirmation asks for the same six-digit access code used to start that exact show. No browser session permission or saved PIN is needed.
- Reject other codes, expired/revoked codes, stale show dialogs and replacement/scheduled/ambiguous FPP runs. Limit code guesses across browsers and keep graceful stop and duplicate-request protections. Existing HA feature switches and timing controls are unchanged.

## 0.7.21 — Per-code visitor expiration

- Choose 1 hour, 8 hours (default), 24 hours, 7 days, 30 days or Never expires for each visitor access code in authenticated HA setup. Permanent codes persist across add-on restarts; existing code deadlines, individual and all-code revocation, configured show scope, guessing limits, and End Show ownership checks are preserved. Add expiry and persistence regression tests and update documentation/screenshot examples. No audio timing changes.

## 0.7.20 — iPhone output selection and End Show dialog

- Start iPhone Web Audio Car Audio / Bluetooth with a +175 ms trial correction on top of Safari's reported latency. Phone Speaker starts at zero. Reset restores the selected default; confirmation folds the adjustment into the held total only once. The shared car/Bluetooth selection cannot distinguish CarPlay from ordinary Bluetooth.
- Explicit output changes discard previous claim/verified/manual timing, recheck the selected estimator and resync without a reload. Phone Speaker overrides stale reported output latency. Android timing unchanged.
- Theme End Show confirmation on both streaming and FM pages; keep the existing authorization and graceful-stop gates. Cancel is the default focus. Revalidate eligibility and token before posting.

## 0.7.19 — HTTPS startup and shutdown reliability

- Run nginx in the foreground under the add-on's process supervisor, track the backend and helpers, and explicitly stop/reap owned children on shutdown or critical-service failure. Bound worker drain time to avoid lingering HTTPS sockets. Report genuine bind failures without touching other services or changing configured ports.
- Raise the soft open-file limit when permitted; otherwise size nginx worker connections to the actual descriptor limit with headroom. No changes to audio timing, visitor authorization, or port forwarding. Live HA restart validation pending.

## 0.7.18 — Theme the access-code reminder

- Replace the browser-native Listen-first alert with an accessible xListen-styled dialog matching the existing Auto-sync popup. Keep the Android car/Bluetooth explanation and focus the Listen button on dismissal. No change to playback, calibration, access-code or End Show behavior.

## 0.7.17 — Quick Auto-sync volume reminder

- Remind visitors to set a comfortable, moderate media volume and keep the vehicle quiet before running Quick Auto-sync, both in the Android Listen prompt and the Quick Auto-sync panel. No changes to calibration, signal gain or playback behavior.

## 0.7.16 — Access-code listening reminder

- If a visitor taps the access-code field before Tap to Listen, show a reminder and bring the Listen button into view. Explain the Auto-sync guidance specifically for Android car/Bluetooth listeners. The real PIN field and Start Show remain disabled until listening is active; FM, no-code starts, calibration and End Show authorization are unchanged.

## 0.7.15 — Safari timing recovery and optional visitor End Show

- iPhone Web Audio: recheck browser-reported latency on Listen, refresh/player change, reset, output selection, detectable route changes and recovery. Fresh running-context samples must settle before replacing the held estimate. Manual correction range on iPhone is now −1500 to +1500 ms; separate browser estimate, manual adjustment and total are displayed. A reset clears confirmed timing; an ordinary recheck preserves it on the same output. Browser estimates are not physical measurements. Android timing algorithms remain unchanged.
- Add opt-in `visitor_end_enabled` (default false). Requires Visitor Start and code protection. A successful code-authorized start can grant a browser-tab capability for the identified unscheduled playlist instance; a revoked/expired code, different run, unsupported preset or disabled setting cannot stop a show. Stop Listening remains local. FPP Stop Gracefully (not Stop Now or Stop After Loop) finishes the current entry and runs configured Lead Out. Display confirmed pending/ended state and authenticated admin status. A lost/ambiguous response is not automatically retried.
- Add simulated fresh-reading and visitor authorization regressions. Physical CarPlay and live FPP/HA shutdown verification remain required.

## 0.7.14 — Administration and documentation

- Replace static relay instructions with read-only FPP timing status in authenticated HA setup, using the existing local status poll. Distinguish current relay reception, fallback source, idle and unavailable status; no playback changes. Organize owner, visitor and developer documentation; update screenshot generators for the current interface. Rendered screenshot publication and live HA validation pending.

## 0.7.13 — Safari browser recommendation and stable promotion

- Recommend Safari before starting playback in identifiable alternate/in-app iOS browsers, matching Android's Chrome recommendation. Copy the full show URL or continue in the current browser; no unsupported automatic Safari launch. No prompt in detected Safari. Preserve timing and song handoff. Stable promotion authorized by maintainer; physical acceptance still pending.

## 0.7.12 — Stable release candidate preparation (Safari Preview)

- Preserve Stable HA identity for eventual promotion; master remains unchanged. Android phone-speaker show-start guidance no longer asks for Auto-sync. Restrict public routes to visitor resources; standalone Safari research labs remain local-only. Reserve visitor-control port in public listener configuration. Update iPhone engine-default test and current release documentation. No change to playback/handoff or calibration algorithms; Android Preview quiet-car changes deferred. Real-show acceptance and full regression suite pending.

## 0.7.11 — Visitor controls and source parity (Safari preview)

- Re-selecting the active iPhone output is a no-op; actual output-mode changes retain existing timing invalidation. Standard Audio exposes manual timing and audible confirmation without claiming an output-latency lock; hides unavailable Web Audio controls. Restore root/add-on source parity and run visitor regressions against packaged HTML. Preserve the predecoded handoff and audio algorithms. Physical and live HA testing pending.

## 0.7.10 — Platform-aware visitor controls (Safari preview)

- Collapse synchronization controls for phone-speaker visitors; suppress the Android Bluetooth prompt for explicit phone-speaker selection. Keep Android Quick Auto-sync available and move iOS microphone calibration and estimator experiments under Advanced / debug. Add regular Bluetooth timing guidance and align welcome heading with player. Preserve playback and predecode algorithms. HA add-on only; physical testing pending.

## 0.7.09 — Immediate iPhone predecoded song handoff (experimental)

- Keep the completed next-song AudioBuffer alongside its promise. When FPP authorizes a matching new song, promote it synchronously and schedule playback in the same controller tick, avoiding unconditional loading/buffering states and an extra timer wake. Incomplete/mismatched buffers retain the normal path. Log predecode completion and same-tick scheduling; this is processing time, not acoustic latency. iOS Web Audio only, no change to output compensation, FPP authority, Android playback or stable branch. A real FPP stop/start interval and the existing graph scheduling lead remain. Physical and integration tests pending.

## 0.7.08 — Visitor start and code parity (Safari preview)

- Port the Android Preview optional visitor start and HA admin code manager (persistent labeled, revocable 8-hour codes). Keep start disabled and code protection enabled by default; same-origin TLS POST protection and fixed FPP target retained. iOS timing prompt uses selected output and audible confirmation rather than requiring a microphone test. Android/stable branches and sync algorithms remain untouched. No live deployment or integration test performed.

## 0.7.07 — Shared visitor welcome flow (Safari preview)

- Restore Android Preview welcome page, FM frequency/status, listening choice, and timing confirmation prompt. iOS Web Audio selects zero automatic compensation for phone speaker and reported latency for car/Bluetooth from the visitor selection; explicit diagnostic query overrides remain. Visible output buttons switch in place. Android timing logic and separate Android/stable branches untouched. No physical audio-route detection claimed. Visitor show-start backend still to be ported. Integration and field testing pending.

## 0.7.06 — iPhone explicit output and playlist lookahead (experimental branch)

- Explicit Phone speaker (zero automatic compensation) and Car/Bluetooth (reported latency) controls, with output selection retained in this tab; Timestamp comparison remains available. No automatic CarPlay inference. Passively log audio-session and remote-playback events. Port the existing 0.6.69 read-only FPP lookahead from Android Preview to iOS Web Audio only; use configured private LAN FPP address or imported host, preload one validated next song 30 seconds ahead, retain FPP prepare as authority, and allow confirmed unlimited fixed-order repeat wrapping to first main item. Reshuffle-at-wrap and ambiguous entries remain fallback cases. No new Android playback behavior, FPP plugin changes or stable merge. Physical and integration testing pending.

## 0.7.05 — iPhone reported latency default (experimental branch)

- Prefer reported output latency + base latency for iOS Web Audio live playback. Bill's live CarPlay A/B/A/B comparison found a repeatable ~65.6 ms estimator difference and favored the reported option by ear against FM. Keep Timestamp available in the existing selector and via `?ioslat=timestamp`; no fixed delay or stored calibration is added. Existing fallback for unavailable reported latency, Android/desktop defaults and synchronization algorithms remain unchanged. Synthetic preference checks passed; field verification after reload and on other routes still needed.

## 0.7.04 — iPhone live Web Audio focus (experimental branch)

- Auto-mode iPhone/iPad now prefers Web Audio; explicit standard selection and existing failure fallback remain. Android and desktop engine-selection truth table unchanged. Safari Lab default follows the iOS auto choice. Actual show player offers a short copyable comparison of timestamp, reported output+base, applied compensation, user/global offset, internal error, clock uncertainty/RTT, heartbeat age and correction counters. Samples are collected only during visible, connected, stable live playback; capturing never changes offsets or estimators. Existing estimator behavior and sync controller are unchanged. Synthetic default/fallback and summary checks passed; physical playback and screen lock not verified.

## 0.7.03 — Mini Light Show (Safari Lab)

- Default to an original 5.6-second musical phrase with eight matched Christmas prop cues (tree, arches, windows, candy canes, stars, finale). Start directly in unrestricted fine tuning at 0 ms, without A/B; retain the original Flash + Beat as a selectable test. Both native HTML audio and Web Audio use identical generated 24 kHz PCM. Changes latch at phrase boundaries; confirm after two complete unchanged phrases. Record cue frame lateness, phrase count and adjustment history. No offset applied, no sensors or production playback changes. Synthetic cue/PCM/phase tests passed; physical Safari/CarPlay test pending.

## 0.7.02 — Flash + Beat unrestricted fine adjustment (Safari Lab)

- A/B votes now choose the initial fine-tuning midpoint only. Both engines permit the full -200 to +1400 ms phase range; former coarse boundaries no longer reject results. Preserve ±10 ms controls, true range-edge rejection, continuous beat, report-only behavior and both-pulse confirmation. Schedule using the full negative-advance bound; regression covers 180 ms after a 200–600 ms coarse bracket. No production playback changes.

## 0.7.01 — Compare standard audio and Web Audio (Safari Lab)

- Default to the saved show engine, permit explicit Standard Audio or Web Audio without changing show settings, and label the user-confirmed output. Native HTML audio plays a local PCM beat file and uses its media timeline for the screen phase, with the normal iOS keepalive preference. Web Audio retains the existing player path. Native WAV grid/sign checks passed; media-clock precision, CarPlay routing and equivalence to show MP3 remain unverified. Report only, no show or Android playback changes.

## 0.7.00 — Flash + Beat live fine tuning (Safari Lab only)

- Two coarse blind A/B choices, or Both close, open a continuous fixed-cadence beat and live phase slider with ±10 ms buttons. Keep audio scheduling on the existing WebAudioPlayer output, shift the visual reference equivalently, and latch changes per beat. Confirm only after two unchanged pulses; reject edge and inconclusive results. Report only; no show calibration, sensor capture or Android playback changes. Synthetic core checks passed; physical CarPlay verification pending.

## 0.6.99 — Flash + Beat startup repair

- Remove the saved-engine and user-agent startup gates for the explicit Safari Lab Web Audio test; log whether the normal player's saved engine matches, without writing any settings. Show script-load errors, bound audio startup to five seconds and retain failure details for copying. Existing show playback and motion experiments are unchanged. Mocked startup checks; real CarPlay not verified.

## 0.6.98 — Safari Lab Flash + Beat (report only)

- Add six blind A/B votes with replay and inconclusive exit, using the existing WebAudioPlayer and its saved show route (keepalive or stream). No mic, camera, motion sensors, FPP calls, timing writes or calibration application. Positive candidate advances graph audio relative to the screen marker; subjective estimate, not independently measured physical latency. Preserve previous motion experiments. Synthetic search/sign checks passed; iPhone/CarPlay validation pending.

## 0.6.97 — Continuous motion timing research

- Add experimental continuous coded-buffer timing mode with independent normal, silent, +100 ms and return windows; finer smoothed-envelope correlation and explicit precision diagnostics. Preserve 0.6.96 quick and long fallback protocols. Log browser output/base latency and output timestamps as claims, not physical measurements. Save strictly passing continuous phone references locally for 24 hours, compare matching method/channel/browser/sample-rate references by frequency, and allow clearing. Different frequencies and mechanical coupling remain unverified sources of bias; no production calibration or offsets applied. Synthetic checks passed; physical validation pending. Target ~23 seconds excluding permission/audio initialization.

## 0.6.96 — Enhanced multi-channel motion research

- Add selectable enhanced quick diagnostic: analyze individual and combined axes of linear acceleration, gravity-inclusive acceleration and rotation simultaneously; rank candidate frequency/channel pairs and hold the chosen channel fixed during independent timing controls. Phone-only enhanced single-tone amplitude 0.35 (previous 0.12), CarPlay amplitude unchanged. Exploratory 3 dB discovery and separately labeled weak evidence; original strict 6 dB timing gate remains. Log DOM event/handler/graph timestamp statistics without treating DOM timestamps as native measurement timestamps. Preserve legacy quick and long fallback modes; no applied offsets or production calibration changes. Hardware validation pending.

## 0.6.95 — Short motion diagnostics (experimental)

- Add quick eight-band frequency discovery and independent four-stage motion timing validation, early rejection, and a brief gross-motion check. Keep original long CarPlay and A/B/A modes; no microphone, production calibration, Android behavior, or applied offsets. Targets ~19 and ~27 seconds excluding setup; hardware validation pending.

## 0.6.94 — Motion route comparison

- Add selectable iPhone speaker → CarPlay → iPhone speaker comparison, reusing the unchanged five-stage automatic motion detector for each route. Confirm the output after each user-controlled handoff; fresh audio context per group, no routing changes during measurement. Record per-route controls, corrected candidate medians, spread and repeatability; report relative route difference only when all groups pass and phone baseline repeats. Retain original CarPlay-only mode, no microphone or absolute latency inference, no production calibration changes. Synthetic comparison checks passed; physical baseline pending.

## 0.6.93 — Automatic motion lab sequence

- Run all five motion stages automatically after one audio-start confirmation and eight-second placement countdown. Silent control uses zero gain on the test source; keepalive and AudioContext remain active. No stereo volume changes or per-stage taps. Optional screen wake lock; reject interruptions. Preserve 0.6.92 detector, timing controls, thresholds, and raw export. No production calibration changes; absolute latency remains unset.

## 0.6.92 — Mic-free Safari motion timing lab

- Add an isolated DeviceMotion bass-envelope experiment: normal, muted, restored, +100 ms scheduled control and return, using the same coded 47/73/91 Hz pattern and WebAudio keepalive output. Logs raw axes, event/graph times, sample coverage and envelope lag, requires mute rejection, volume recovery and reversible added delay; no absolute latency or applied offset. Adds exact research-page/script public allowlist entries; no other routing or production calibration changes. Synthetic controls tested; physical Safari validation pending.

## 0.6.91 — Mic-free Safari Video Timing Lab

- Isolated native MP4 route A/B/A experiment: preloaded H.264/AAC clip, iPhone speaker → CarPlay → iPhone speaker, four-second settling then twelve-second foreground frame timestamp capture per route. Logs actual route confirmations, handoffs, frame/currentTime clock relationships, dropped callbacks and interruptions; no microphone, camera, WebAudio or applied latency. Generates synthetic clip at add-on build time using temporary ffmpeg dependency. Static lab page, script and exact MP4 allowed on research HTTPS listeners; admin/status restrictions retained. No production playback or calibration changes. On-device validation pending.

## 0.6.90 — Safari Lab accept automatic microphone selection

- WAV capture accepts any automatically selected microphone (including CarPlay) for comparison, logs the actual label and tags all exported WAV filenames with the microphone name. Playback initialization, continuous capture, fixed-gain listening copy and vehicle-output confirmations remain unchanged. No forced microphone selection, timing measurement or calibration changes. Cellular allowlist from 0.6.89 retained. Hardware validation pending.

## 0.6.89 — Safari Lab cellular access

- On this experimental branch only, allow the exact Safari Lab page and its three diagnostic JavaScript files on the existing public HTTPS listener. Retain all other public restrictions, request limits, and the default-deny fallback. No status, admin, debug, microphone upload, or additional backend proxy endpoints. WAV diagnostics unchanged except build label. Live cellular validation pending.

## 0.6.88 — Safari Lab continuous microphone WAV capture

- Add a dedicated automatic-microphone CarPlay diagnostic preserving the 0.6.86 startup and keepalive. One continuous recording spans spoken cues and normal/muted/restored volume stages. Local export of unscaled float32 microphone WAV, fixed-gain PCM16 listening WAV and original playback reference; stage sample positions, capture integrity, volume comparisons and route confirmations in report. No sweep changes or latency estimate. No audio upload. Physical Safari validation pending.

## 0.6.87 — Safari Lab embedded sweep controls

- Preserve 0.6.86 music mode; add automatic and exact built-in iPhone input modes with the same playback initialization, repeated music and embedded unmodified sweep400 train. Confirm car output, record per-stage and continuous frequency-band energy, require mute/recovery and 0/+100/0 delay controls, and keep playing after mic closure for route confirmation. CarPlay mic runs are reported as inconclusive. No applied timing, production algorithm, Android, FPP or FM changes. Hardware validation pending.

## 0.6.86 — Safari Lab continuous music correlation

- Add an isolated CarPlay music experiment using the existing WebAudioPlayer keepalive route and original generated music WAV through its normal decode path. Test normal/muted/restored car stereo volume and a real +100 ms DelayNode control, then remove the delay. Report graph capture candidates only; no saved offset, FM/FPP changes, live markers or production calibration changes. Physical validation pending.

## 0.6.85 — Safari Lab CarPlay residual diagnostics

- Add CarPlay residual test with extended capture, quiet/active energy and frequency samples, strict and exploratory correlation, plus a longer irregular coded-noise train. Diagnostic only.
- Add one continuous low-level playback routing check with verified built-in input. No calibration applied; physical validation pending.

## 0.6.84 — Safari Lab CarPlay route experiments

- Test verified built-in microphone with auto, playback, or HTML audio output. HTML audio requires a separate play gesture and reports detection only, not latency. No automatic correction; existing sweep and production defaults unchanged. Physical validation pending.

## 0.6.83 — Safari Lab spoken TAP experiment

- Optional simultaneous spoken TAP and screen touch, five attempts per phase, with acoustic peak diagnostics. Diagnostic only; no automatic adjustment. Existing sweep and Android behavior unchanged.
- Physical iPhone validation pending.

## 0.6.82 — Shorter Safari tap control experiment

- Interleave three quiet tap groups with normal, +100 ms and repeated normal sweep trains. Remove deliberate main-thread load and the unreliable noise train from this diagnostic. Report raw underlying delay and tap drift; reject unstable controls or sweep skew. No automatic correction or production timing changes. Hardware validation pending.

## 0.6.81 — Safari tap timing diagnostics

- Separate sweep and noise trains, use an explicit scheduled +100 ms control, compare local clock fits with bracket and event-handler mappings, and report per-burst diagnostics. Still report-only; unknown touch bias and playback-route equivalence remain unresolved. Hardware validation pending.

## 0.6.80 — Safari tap timing experiment

- Add an isolated report-only touch/acoustic timing experiment with continuous AudioWorklet capture, quiet and loaded touch events, normal and +100 ms test trains, clock and capture checks. Unknown physical touch-to-DOM latency and playback-route equivalence remain unresolved; never apply a correction. Hardware validation pending.

## 0.6.79 — Safari sink assignment gesture

- Add a fresh assignment tap after output discovery; assign four fixed media elements before recording rather than switching sinks mid-test. Log each assignment and playback result, preserve partial measurements, and remove teardown context events. Diagnostic only; hardware routing and absolute latency remain unverified.

## 0.6.78 — Recognize iOS output labels

- Safari Lab now recognizes the plain Speaker label and excludes Receiver when identifying the handset and external output. The 0.6.77 hardware report exposed three distinct output IDs after microphone permission; physical routing remains unverified. No production timing changes.

## 0.6.77 — Safari differential output routing lab

- Add a diagnostic-only dual-output experiment with continuous microphone recording, fail-fast output enumeration, reversed element assignments, same-sink and +100 ms controls, and a direct Web Audio comparison. Reject interrupted capture or failed controls; never apply timing or infer absolute latency. Hardware validation pending. Production calibration behavior unchanged.

## 0.6.76 — Safari system-selected input and route validation

- Restore unforced system microphone selection to avoid the confirmed handset reroute. Flag Safari physical routes as unverified, reject device-change events and graph-rate changes, and prevent automatic application of own-chirp estimates with unknown capture/profile latency. Add isolated auto-session strategy to Safari Lab. Hardware and regression verification pending.

## 0.6.75 — Safari microphone selection and cancellation hardware test

- Protect microphone selection from Media Session pause/stop events while retaining explicit in-page cancellation; record cancellation source and early failure details. Avoid redundant audio-session transition before the Safari-specific microphone request.
- Preserve the Stop handler regression contract and add mocked microphone selection/refusal/cleanup tests. Configured Sync controller regressions passed on the candidate before this version bump. Physical microphone/output routing and automatic acoustic latency remain unverified. No Android branch or main changes.

## 0.6.74 — Safari built-in microphone selection experiment

- Request the built-in input by exact device ID when available; otherwise request under auto audio session, inspect the granted input, and retry once if needed. Restore playback and reject calibration if built-in input is not identified. Safari Lab exposes the same strategy and logs the granted microphone. Physical output routing and capture latency remain unverified. Android paths unchanged.

## 0.6.73 — Simplified reference test and Safari microphone routing (hardware verification pending)

- Reference lab automatically fetches the current song and position, uses longer correlation windows, checks show epoch, and reports setup errors. iOS Web Audio calibration uses the Safari Lab plain microphone request and checks raw outputLatency before/open/after; no new auto-apply rules. Closed context probe readings are not marked valid.

## 0.6.72 — Independent acoustic reference lab (hardware verification pending)

- Add second-device acoustic recorder with reference-only and Bluetooth-only windows, local song correlation, repeatability and gap checks, and copyable report. No timing changes are applied. Production calibration unchanged.

## 0.6.71 — iOS fast manual timing experiment (hardware verification pending)

- Add iOS-only optional immediate resync on manual offset changes and live effective compensation display. Original gradual correction remains available by unchecking Fast manual timing. No calibration or Android algorithm changes.

## 0.6.70 — Experimental iOS estimator comparison (hardware verification pending)

- Add iOS-only opt-in reported output plus base latency estimator, original timestamp comparison, explicit fresh context button, and compact Safari Lab report. Default estimator and Android behavior unchanged. No automatic context replacement or microphone calibration changes.

## 0.6.69 — Safari Lab expanded diagnostics (hardware verification pending)

- Add playback-only probe, context latency hint and microphone rate options, continuous latency/clock snapshots, microphone track events, graph-loop calculations, JSON export and last-report recovery. Add Copy log to calibration details. Production timing algorithms unchanged.

## 0.6.68 — Safari Lab diagnostic only

- Add local Safari route/clock probe with two audio-session strategies, before/during/after audible checks, worker and main-thread capture capability, actual granted microphone settings, and graph-clock diagnostics. Never applies timing. No production playback changes; physical modern iPhone verification pending.

## 0.6.67 — recommend Chrome on other Android browsers

- Before starting audio, recognized non-Chrome Android browsers and Android WebViews offer Open in Chrome or Continue in this browser. Use a user-initiated Android intent targeting Chrome with the current show URL, including scheme and port. Manual copy/paste and Play Store instructions remain available if the browser blocks the handoff or Chrome is missing. No automatic redirect, no double playback. Offer once per page; iOS, desktop and tested Android Chrome behavior unchanged. UA-spoofing browsers may be indistinguishable from Chrome.
- No changes to calibration or audio controller. Intent launch itself requires device verification.

## 0.6.66 — Quick-first visitor UI and same-page timing retention

- Supported Android Chrome: Listen offers Quick Auto-sync directly or Skip. Keep the older reconnect guidance for unsupported browsers. Precision calibration stays available in a collapsed section. Quick progress, trial, confirmation and Undo stay next to Quick Auto-sync. Wrap long diagnostics to prevent mobile viewport overflow.
- Stop and Listen keep the in-memory Web Audio calibrated total on the same page. A detected audio output change (including while stopped), refresh or explicit timing reset still invalidates it. The same output cannot be guaranteed when the browser does not report a device change. Legacy element trials retain their previous behavior.
- No changes to the acoustic algorithm or sync controller. Physical UI and restart validation pending.

## 0.6.65 — narrow weak-trial regression guard

- Restrict the newly introduced idle weak-signal trial to complete five-burst pairs with consistent confidence flags. Preserve the previous eight-burst rejection and the 0.6.64 strong-pair automatic timing path. No changes to waveform, timing estimates, or playback controller.
- Add the confirmed 0.6.64 field case as a regression test. On the tested Android Chrome setup Quick Auto-sync automatically applied 310 ms while FPP was idle and the user confirmed by ear once playback began. This does not establish universal hardware compatibility.

## 0.6.64 — stronger short coded signal and regression bench

- Quick coded noise has higher RMS at the same peak, with irregular spacing to avoid competing alignments at 44.1 kHz. Measurement duration remains under four seconds of signal. Precision waveforms unchanged.
- Low-energy complete five-burst trains with strong independent matched-filter evidence and tight timestamp agreement may corroborate a strong train for an explicit reversible trial only. No low-SNR automatic application. Keep route checks and log individual matched-filter strengths and rivals.
- Expanded exact-code regression tests for noisy/echoed recordings, seven delays at two sample rates, and field-shaped Bluetooth rejection. Added an opt-in Chromium OfflineAudioContext bench (`node test/quick-browser-test.js` with Playwright); not an Android hardware emulator or new automatic CI workflow. Physical field verification pending.

## 0.6.63 — Quick clock validation repair

- Keep 0.6.62's short shared recording. Assess render-clock stationarity using quarter medians rather than rejecting steady block-clock oscillation above 15 ms; retain bounded jitter and reject actual shifts. Include separate failure reasons, clock statistics and capture chunk counts in copied diagnostics.
- Stable high browser claims with corroborating long post-mic probe may confirm a close acoustic estimate despite short probe jitter. Near disagreement offers a reversible trial instead of silently changing already-working playback. No precision-calibration or playback-controller changes. Physical accuracy not yet verified.

## 0.6.62 — Continuous Quick Auto-sync (field candidate)

- Quick only: one interleaved five-sweep/five-coded-noise buffer, one capture clock, per-burst capture timestamp mapping, no automatic repeat trains. Reject unstable burst timestamps and retain the 10 ms full-signal agreement gate. Keep existing route checks, reversible session estimate and precision calibration unchanged.
- Skip waiting for nonexistent playback claims when FPP is idle; run the active post-mic claim and longer direct probe concurrently. Actual phone/vehicle runtime and acoustic accuracy require field testing.

## 0.6.61 — Quick idle recovery and quieter development CI

- Reuse robust longer-probe validation while idle. Automatically prepare a session estimate for consistently low browser claims or a high initial claim agreeing within 30 ms with both acoustic measurements' selected total, then collapsing to consistent low readings. Full strong acoustic pair, unchanged session and no reported route events remain mandatory. Other bounded conflicting idle results can offer an explicit reversible trial rather than automatic application. Confirm by ear only once playback starts.
- Stop automatic Browser clock comparison runs on android-context-recovery; manual dispatch remains, controller regression tests unchanged.

## 0.6.60 — Quick Auto-sync: distinguish timestamp jitter from route changes

- Always collect a longer independent post-mic probe in Quick Auto-sync; record raw and central spread, half-window median movement and actual fresh playback claim, including on rejection.
- For a repeatable strong complete acoustic pair with consistently low browser medians and a much larger measured delay, accept short-window timestamp jitter only if the longer probe is robust and all medians agree. Preserve route/engine/mic event checks, automatic mode and zero manual offset. If noisy but corroborated, offer a reversible trial instead of discarding the measurement. No change to normal playback or legacy calibration.

## 0.6.59 — Quick idle diagnostics and consistent probe limits

- Use the existing 30 ms probe spread limit for the late idle probe as well as the before/open/after probes; keep the total median spread across all probes at 20 ms. No relaxation of acoustic strength, complete-pair, route, offset, or session checks.
- Include each idle eligibility gate and raw probe summaries in the copied report and timing log. Distinguish missing playback data from a failed idle gate.

## 0.6.58 — Quick Auto-sync: prepare estimated timing while the show is idle

- With no fresh playback claim, allow an undoable session estimate only when two complete strong independent signals agree within 10 ms, stable direct output probes agree throughout and after calibration, and the estimate exceeds every probe by at least 100 ms. Keep device/engine/track checks, automatic unlocked mode and zero manual offset requirements. A late stable idle probe is mandatory. Existing close-estimate behavior unchanged.
- Require show playback before confirming the idle estimate by ear. Resume normal device-event invalidation immediately after an idle estimate. No fixed microphone offset, no persistence across listening sessions, and no changes to ordinary playback, Firefox, Apple or precision calibration.

## 0.6.57 — Quick Auto-sync: already-close output while idle

- If the automatic estimate, both acoustic signals and steady before/open/after readings agree within 10 ms, keep automatic timing unchanged. When show playback is idle and the fresh playback claim is unavailable, allow a second steady direct output probe to establish this no-change result only. Do not authorize a correction from idle probes, change an existing calibration/manual offset, or bypass device-change checks.
- Distinguish missing playback samples from unstable output. No change to chirps, normal playback or the two-step workflow.

## 0.6.56 — Quick Auto-sync: fewer retries and narrow claim-collapse handling

- Use 10 ms agreement for two strong 8/8 capture trains, matching the two-step tolerance; weaker/partial pairs still need 5 ms. No signal or recording-duration change.
- Automatically apply a reversible session estimate for the field-observed ~100 ms to low Chrome claim collapse only with stable pre/open/post probes, two strong complete acoustic signals, low readings during both signals, a fresh corroborating low post-mic claim, no reported device change and an active unchanged listening engine. All other disagreements retain explicit trial or rejection.
- Preserve the two-step workflow and normal playback. No inferred fixed microphone correction. Field verification pending.

## 0.6.55 — Quick Auto-sync signal-quality retry

- Apply the same Quick quality criteria to early stopping and final acceptance. Log why a pair fails. Two strong agreeing signals still auto-apply; a weaker 6–10 dB reading with all eight bursts and a corroborating strong different signal can be offered as a reversible trial after retries. Reject inconsistent qualifying delays, two weak signals and route changes.
- Correct a rounding expectation in the Firefox clock-sampling test (285.9 ms is the actual reported reading). No playback or baseline changes.

## 0.6.54 — Experimental Quick Auto-sync

- Android Chrome Web Audio with microphone capture timestamps: separate Quick Auto-sync button ignores saved Step 1; measures two different signals, requires close agreement, clean timestamp continuity and stable audio route, applies estimated absolute total for this session with Undo and confirmation. Conflicting browser readings require explicit trial; real device events refuse. Existing precision workflow retained.
- Extend capture-based total limit and manual offset maximum to 1500 ms; widen capture measurement search. Firefox legacy calibration limits and normal playback behavior unchanged. Field validation pending.

## 0.6.53 — One-step calibration research diagnostics

- Log absolute capture-timestamp loop, graph-clock loop, measured microphone track latency stats (where exposed), graph loop minus input stats, and existing baseline for each Web Audio chirp. Diagnostic only: no calibration thresholds, playback engine, baseline requirement or visitor workflow changes.

## 0.6.52 — Firefox Auto-sync applies reliable measurements immediately

- Android Firefox Web Audio: a matching speaker baseline, two clean AudioWorklet acoustic totals within 15 ms, stable before/during/after output readings and no device events allow Step 2 to apply the measured total automatically, with existing confirm and Undo. No extra Try tap for reliable measurements. Keep explicit trial for uncertain results. No playback or Chrome/Apple calibration changes. Physical verification pending.

## 0.6.51 — Android Firefox automatic Bluetooth compensation (field candidate)

- Default Android Firefox to Web Audio, retry once after migrating previous engine override, preserve explicit later overrides and fallback. Keep playback latency hint. Prefer finite reported outputLatency + baseLatency over projected timestamp on Android Firefox only, in playback and calibration; keep timestamps visible. Legacy acoustic trials use a measured total on Web Audio rather than adding the same delay twice. Chrome, Apple, Bluetooth notice unchanged. Physical verification pending.

## 0.6.50 — Android Firefox calibration trial

- Android Firefox standard player only: strong legacy chirp readings above 250 ms may become a reversible trial with matching phone-speaker baseline, agreeing independent readings, AudioWorklet and existing route/engine checks. No Bluetooth identification required. No auto-apply or persistence; Undo, Stop and detected route change restore previous timing. Chrome calibration and playback engines unchanged. Field test pending.

## 0.6.49 — show Bluetooth notice directly on Listen

- Move the notice from playback-status rendering to the actual Listen start path, immediately after starting the player. No playing/buffering, output-latency or engine gate; Android Chrome only, once per session. Dismissal leaves playback running. Add a non-modal fallback if showModal fails and a visible page version for cache verification. No audio or synchronization changes. Physical test pending.

## 0.6.48 — Android Bluetooth reconnect notice (field-test candidate)

- Restore the stable 0.6.42 playback, sync and calibration behavior; remove the unsuccessful fresh-context, sink-reset and media-first experiments. Add a dismissible Android Chrome Web Audio notice once music starts playing. Visitors using Bluetooth are instructed to swipe down, turn Bluetooth off, turn it back on and select their device while xListen continues listening. Allow roughly 15–20 seconds to resynchronize; other outputs skip. Once per listening session, not every song. No automatic Bluetooth detection, forced reset, guessed offset or change to Apple/Firefox behavior. Physical vehicle validation pending.

## 0.6.47 — experimental Android media-element-first startup

- Remove failed silent/default sink switching from 0.6.46. On Android Chrome interactive keepalive fresh startup, start the replacement HTML audio element in the Listen tap, wait for its play promise and 500 ms of settling, then create/resume Web Audio using that same element and existing keepalive URL without resetting its source. No offset changes. Bounded play timeout (1.5 s) falls back to ordinary startup; Stop cancels pending startup. `?prime=0` is the 0.6.45 fresh-chain control; `?fresh=0` remains the suspend/resume control. No change to Firefox/Apple playback paths. Physical verification pending.

## 0.6.46 — experimental Android output sink reset

- Android Chrome interactive Web Audio keepalive only: after fresh-context warm-up, try `AudioContext.setSinkId({type:"none"})` then `setSinkId("")` before connecting to the show, then settle one second. Log transitions and latency. Unsupported/denied silent switch with confirmed default output falls through; timeout or failed default restore closes the context and disables the experiment for this tab. Next Listen uses normal output. No microphone/device selection prompt requested. `?sinkreset=0` restores 0.6.45 startup; `?fresh=0` remains the suspend/resume control. No estimator or Apple/Firefox behavior change. Physical verification pending.

## 0.6.45 — experimental full playback chain restart

- On the existing Android fresh Listen path, replace the HTML audio element as well as the already-closed AudioContext. Bind playback handlers to the new element and ignore stale element events. Clear document MediaSession metadata and playback state before starting, preserving action handlers. Retain the one-second warm-up. No changes to latency estimator or calibration math.
- 0.6.44 had one successful Bluetooth startup (8 ms at unlock, 270 ms after warm-up), but two later starts stayed at 8 ms, including Stop/Listen after a successful physical reconnect. Bill reports a full page refresh restores correct Bluetooth reporting; Stop/Listen does not. This experiment cannot recreate the document itself or guarantee an Android route reset. Physical verification pending. Same test branch; disable with `?fresh=0`.

## 0.6.44 — experimental Android fresh Listen (test branch only)

- Close idle/previous context before creating a new context in the Listen tap. Wait one second before starting the show connection, with startup diagnostics. Cancel pending startup on Stop. Android Chrome interactive keepalive only; disable with `?fresh=0`. Reset audio clock requires another Listen tap. No changes to estimator or calibration math. Based on master 0.6.42, excluding the failed 0.6.43 parallel context probe. Physical testing pending.

## 0.6.42 — Android Chrome interactive audio buffering

- Default to the Web Audio interactive latency hint on Android Chrome only. Existing explicit latency preferences remain respected; `?latency=default` selects the platform default, and `?latency=playback` restores the previous buffering mode. Firefox, Apple, desktop and other Android browsers retain their previous defaults.
- Physical 0.6.41 Android tests: built-in speaker with Bluetooth enabled, refresh, 51 seconds hidden, actual Bluetooth speaker, disconnect and reconnect all returned to audible sync at zero manual offset. Browser compensation was about 22–25 ms on the phone and 266–292 ms on the Bluetooth speaker.
- Keep the controller, latency filter, calibration safeguards and storage namespaces unchanged. Live route changes still take about 15 seconds to settle; faster recovery needs separate validation. Results are from one phone and one speaker, not universal device certification.

## 0.6.41 — audio route reporting and latency investigation

- Report low/high/unknown browser delay instead of guessing Bluetooth from a 90 ms threshold. A high-latency phone speaker is not evidence of a Bluetooth route. Log possible device changes rather than claiming physical identity.
- Include audio sample rate and browser-reported latency min/median/max in timing logs, separating browser claim from applied compensation. Preserve the existing timing controller, latency estimator, calibration mathematics and conservative Step 1 safety limits.
- Document Android observations: speaker compensation varied from 62 ms (manual +120–140 ms) to 184–202 ms (manual 0 ms sounded close). Browser buffering or timestamp reporting may vary; acoustic verification is needed to distinguish them. No device-specific offset or automatic reset.

## 0.6.40 — prevent mixed cached browser assets

- Version all five player script URLs and serve non-audio static assets with no-store/no-cache headers. Audio cache policy is unchanged.
- Log page, sync engine, Web Audio and timing-log build IDs; explicitly flag mixed assets. A reported 0.6.39 header with old log rows cannot verify the new timing code.
- Reset the error filter on manual offset changes and hold drift learning for 10 seconds after the final adjustment; do not train oscillator compensation on user-driven target changes.
- Firefox headless clock test explicitly permits audio activation in the test profile only and checks the context is running. Production autoplay behavior is unchanged.

## 0.6.39 — coherent clock sampling and latency diagnostics

- Use one bracketed render-clock reading per Web Audio position estimate and compare the show target at that same monotonic instant. Native media reads use a midpoint bracket. Advance seek targets by elapsed time, not a browser-specific constant.
- Report paired timestamp latency separately from an independent live probe, sample age/span, signed mean error, absolute p95, jitter and server clock uncertainty. Include server version and fuller UA in timing logs.
- Add automated Chromium/Firefox clock comparison using both real browser playback engines against a synthetic show. These headless tests measure internal timing only, not phone speaker or Bluetooth delay.
- Preserve existing automatic latency filtering, verified compensation, Bluetooth protections, engine profiles and defaults. No fixed Chrome offset. Tests cover a simulated 10 ms getter delay and log summaries; actual speaker latency remains unverified.

## 0.6.38 — retain lock-screen song information

- Update MediaSession song metadata before skipping background DOM rendering, so lock-screen and system media controls retain current song information. All 0.6.37 synchronization and recovery changes are included.
- Watchdog HTTP probe regression test now uses a deterministic fake response rather than Node's live fetch.

## 0.6.37 — tighter Apple Web Audio control and playback reliability

- Separate iOS decoded-buffer synchronization from native-element tuning: one-second decisions, 10 ms enter / 4 ms exit deadband, bounded 3–8 s correction, 100 ms hard-seek threshold and limited drift learning. Restore conservative native settings on fallback. Android tuning and audio-engine defaults are unchanged.
- Fix discarded AbortController options, abort superseded current downloads, coordinate the native load watchdog with bounded Web Audio attempts, and cap per-cycle network retries. Clamp decoded-buffer position at its end; allow same-file restart from retained PCM.
- Clear stale sync error during non-playing states and seeks, report player mode/control profile in status, remove the blanket iOS Web Audio warning, and skip hidden-page visitor DOM paints. Do not unmute a fading source during calibration.
- Deduplicate backend prefetch announcements and cancel or time out obsolete native-element prefetch requests.
- Deterministic controller comparison against injected position and context clock errors. Physical iPhone speaker, Bluetooth, microphone and background playback verification remain pending.

## 0.6.36 — native iOS repeated-song restart

- Reload the native iOS audio element once on a new show timeline epoch that moves backward from the end of the same file. Normal mid-track seeks, other platforms, and Web Audio keep the existing behavior. Preserve offsets and calibration.
- Log show state/epoch transitions and native media readiness, network, paused, seeking and ended state for diagnosis. Candidate fix for the simulated iPhone failing to resume a repeated song; simulator playback verification is pending.

## 0.6.35 — recover stalled audio loads and log download/decode stages

- Invalidate old asynchronous loads on stop; discard a stalled same-song request on watchdog reload instead of waiting on it again. Abort discarded downloads where supported and bound download/decode waits. Log actual bytes received, decode start, ready/failure, and player loading state in the timing log.
- No timing or calibration algorithm changes. This addresses concrete loading lifecycle issues found while reviewing the iPad log; the exact cause of its stalled song remains unverified on physical Safari.

## 0.6.34 — background audio download ring

- Blue ring around Listening shows actual background next-song download progress when a byte length is available; otherwise an indeterminate ring. Full ring means download completed, not necessarily decoded or browser-cache playback guaranteed. Hide when the song starts, no next file is announced, calibration runs, or a download fails.
- Track the latest FPP prepare announcement only; do not treat current-track opens as background downloads. No change to FPP lookahead timing, audio synchronization or calibration. Playlist-aware advance announcements remain future work.

## 0.6.33 — legacy Safari audio-clock recovery after microphone capture

- On older Apple browsers without AudioSession, try replacing the Web Audio keepalive-route context once after actual microphone capture. Preserve decoded audio, next-track cache, session timing, and the existing sync connection; rejoin the live show position. Never replace the old context unless the new one is running. Offer Restore audio if automatic recovery is blocked or no track is decoded yet.
- No change to default player selection, Android, standard player, stream route or calibration math. Recovery is a candidate fix for the iPad clock degradation seen after calibration; physical validation is pending.

## 0.6.32 — microphone session cleanup

- Explicitly request capture mode on supported Apple browsers and restore playback mode after calibration or microphone diagnostics, including failed/cancelled tests. Release every capture track and close diagnostic sessions before expensive analysis; close on errors as well. Older browsers without AudioSession remain supported by the existing path.
- This addresses session cleanup only; physical microphone/Bluetooth routing and legacy iPad calibration remain unverified. No calibration math or offsets changed.

## 0.6.31 — playback indicator and verified timing button

- Visitor player uses simple Loading audio, Buffering and Playing labels, with separate connection, idle and error messages only when needed. Shows actual HTML audio buffered ranges and track position; Web Audio shows full buffer only once decoded. No timing or transport changes.

- Restore Back to verified after Auto-sync: it clears only the manual adjustment, retaining the measured session total. In automatic mode Reset to 0 clears only the manual offset. Both are visibly gray and disabled when there is no manual adjustment to undo. No timing math, Step 1, or global offset changes.

## 0.6.30 — missing audio diagnostics and real Reset to 0

- Status JSON checks the current audio file on demand, outside the timing lock. Status and HA import pages warn when the active song is unavailable on disk, even if a cached visitor can still play it.
- Both player engines distinguish confirmed missing audio (HTTP 404/410) from slow loads. Show an amber unavailable button, stop load-stuck reanchors while absent, check availability every 15 seconds, and resume if the file appears or the next track starts. Web Audio stops its rapid internal retries on 404/410.
- Reset to 0 now clears session verified compensation and manual offset, resets Step 2 confirmation and returns to automatic browser timing. Retains Step 1 baseline and global offset.
- Auto-sync is expanded by default and no longer labeled Beta. Measurement-only results are still clearly labeled; safety and confirmation checks are unchanged.
- No HTTPS port, public listener, calibration math or FPP callback changes. FPP plugin version remains independent.

## Documentation refresh — 0.6.29 preview (no runtime change)

- Refresh install, importer, cellular access, session-only calibration and field verification. Label historical captures and illustrative UI references.

## 0.6.29 — preview: explicit acoustic timing trial when Chrome disagrees

- Offer a reversible session-only timing trial on strong independent acoustic readings when conflicting Chrome latency estimates prevent automatic application. Never auto-apply the uncertain result.
- Require two signals, close agreement, valid baseline, steady pre/post probes, corroborating post-mic reading and no detected device changes; weak measurements stay rejected.
- Trial requires an explicit tap, expires after 60 seconds, then uses the existing settling/confirmation and undo flow. Preserve Step 1 and measurement math.

## 0.6.28 — preview: opt-in restricted cellular visitor listener

- Separate HTTPS port (8444 by default), disabled unless enabled; forward WAN 8443 to 8444 rather than the local admin-capable listener.
- Explicit visitor route allowlist, direct flat-file audio serving with symlink protection, request/connection/audio-rate limits and WebSocket origin and message checks.
- Preserve local HTTPS and import functionality. Document public access and limitations.

## 0.6.27 — preview: xListen-themed music import page

- Match the visitor player/status page dark navy palette, cards, blue controls, rounded inputs and responsive layout.
- Present FPP connection, playlist selection and live import status as numbered cards; show live file counts, readable file results and collapsible raw log.
- Keep the existing authenticated ingress routes, transfer validation, idle checks and file ownership behavior unchanged.

## 0.6.26 — preview: distinguish stale playback estimates from current route readings

- Step 2 uses a steady immediate pre-mic probe when the historical playback estimate differs by more than 40 ms; both immediate post-mic probe and fresh playback claim must corroborate it. Device changes and genuinely different post-mic readings still reject calibration.
- Keep Step 1, capture math, and playback controller unchanged. Log historical and fresh claims separately; report rejected results as rejected, not advisory.

## 0.6.25 — preview: writable HA music storage

- Mount media and share read-write so the importer can create and atomically publish audio files in the configured music directory. Keep SSL certificates read-only.
- Check destination writability before contacting FPP for an import; report a clear storage-permission error instead of attempting a download.
- Add a packaging regression check for the importer’s required writable mounts.

## 0.6.24 — preview: support FPP chunked audio downloads

- Use FPP `/api/files/Music` `sizeBytes` as the expected download length; FPP's normal download route can omit Content-Length. If the header exists, require it to agree with the listing.
- Keep bounded downloads, byte count, local SHA-256, temporary files and idle checks. Reject truncated transfers and conflicting sizes without publishing partial audio.

## 0.6.23 — preview: live playlist import status

- Poll the authenticated ingress status endpoint every second; no manual refresh or form resubmission needed.
- Display progress and final imported/updated/unchanged/already on HA counts. Clearly label existing manual files as already on HA, kept without comparison to FPP. Keep transfer logic unchanged.

## 0.6.22 — playlist importer development preview

- Separate Home Assistant ingress admin page; install FPP plugin first, enter FPP LAN IPv4, load playlists, select and import audio. Uses FPP read-only API; no FPP settings writes/restarts.
- Original audio only, deduplicated by name, verified length and local SHA-256, atomic publication. Existing unowned files are preserved, never delete music. Idle checks and rate-limited transfers.
- Source IP and selections persist in /data; repeat imports on demand. Automatic discovery, scheduled sync, full dynamic playlist handling, relay auto-configuration and hardware validation are pending.

## 0.6.21 — successful standard-player measurements are not failures

- Accepted no-correction measurements with the recommended offset already active now display "Already in sync — no adjustment needed", followed by the existing settling countdown and confirmation.
- Advisory measurements that recommend a different offset report measurement complete, not applied; they do not falsely claim synchronization. Actual legacy offset application now explicitly marks the result applied.
- Failed, cancelled and route-changed measurements remain failures. No change to calibration thresholds, engine selection, or default measure-only legacy policy.

## 0.6.20 — truthful Step 1 status on desktop and fallback engines

- Distinguish actual saved baseline from the legacy permission to proceed without one. An unmeasured optional baseline displays "Not measured — optional for this playback mode", never a completed check mark or Redo link.
- Capture-timestamp mode still requires its own stored speaker baseline. Saved fallback microphone measurements are recognized only for the fallback mode.
- Use device-neutral completion labels and "Computer speaker" on desktop. No change to calibration algorithms, engine selection, Step 2 eligibility, or stored baseline keys.

## 0.6.19 — let the audio settle before confirmation

- After successful Step 2, display a four-second settling countdown in the existing Step 2 button before enabling green confirmation. Both confirmation buttons are disabled during settling; the confirmation handler also guards against early clicks.
- Manual fine-tuning while awaiting confirmation restarts the countdown. Retry, Undo, stop and detected route changes cancel pending timers. Music and the measured compensation continue without delay.
- Four seconds is a UI settling allowance, not a measured acoustic guarantee. Calibration math and phone baseline unchanged.

## 0.6.18 — visible Step 2 confirmation

- After a successful Step 2, its existing blue button becomes a green confirmation button. No separate lower confirmation block or scrolling to the manual controls. Try again and Undo remain available before confirmation.
- Both the Step 2 button and manual confirmation show a modal acknowledgement with a high-contrast, bold repeat-Step-2 warning and a Got it button. Confirmation never stops or restarts music.
- Reset/cancel/new measurement restore the blue measurement button; detected session invalidation closes stale success dialogs. Confirmation errors are visible rather than silently swallowed.
- No changes to calibration math, stored phone baseline or audio session policy. Software UI/state tests; phone rendering still needs verification.

## 0.6.17 — clarify session-only calibration

- Step 2 required after refresh, stop/restart, or detected audio reconnection. Step 1 baseline stays saved per audio configuration.
- Replace Remember this with confirmation for this session. Web Audio no longer saves or restores vehicle profiles (old profiles left untouched but ignored); named and unnamed outputs use the same session policy.
- Keep calibration through songs and visibility changes; clear on stop, audio clock reset, manual compensation reset or detected device change outside the mic quiet window. No claim-magnitude route inference for invalidation. Undetected reconnects still require manual Step 2.
- Capture math unchanged; legacy element-player manual offsets unchanged. Software tests only; physical repeatability pending.

## 0.6.16 — allow low-claim car calibration after refresh

- 0.6.15 Android Auto field test: 403.1 / 405.1 ms capture loops, 16/16 bursts, applied 405 ms total, user reported synchronized. Refresh then falsely refused Step 2 when the browser claim was below 90 ms.
- Remove Step 2 low-claim gate and post-test latency-class rejection. Compare pre/post claims directly; retain >40 ms pre/post change guard, device-event checks, required baseline, mic configuration match, signal agreement and plausibility limits. Capture-loop math, baseline keys, Step 1 and default hint unchanged.
- Bound +micheld diagnostic suffix and display applied verified total accurately.
- Regression tests use the 405 ms field example, 50 ms and 89/91 ms claims and a large claim change. Physical repeatability pending.

## 0.6.15 — vehicle audio routing diagnostics and cancellation

- Android Auto field tests: normal interactive music played, but standalone chirps were silent even without mic access. Manual offsets varied across sessions (interactive +360 / +445 ms; balanced +265 / about +500 ms). No claim that these are absolute physical delays.
- Host/debug **Test vehicle audio (no microphone)** uses the running show's existing Web Audio context, destination, HTML keepalive and media session; mutes only the song, restores it after eight chirps, logs context/media/latency every second. No calibration or timing changes. Start normal music first. This isolates audible delivery from microphone activation; actual vehicle validation pending.
- Auto-sync logs audio state before/open/settled/closed mic and when chirps are scheduled/finished. Stop listening cancels calibration and scheduled chirps; cancel wakes the active chirp wait immediately. Do not start show during a calibration. Non-baseline Web Audio calibration requires listening first.
- Accept ordinary latency samples around 100 ms; reject only large relative downward outliers, and do not reset history merely because the delay class crossed 90 ms. Delay class is not a physical route identity. Existing calibration gates and offset calculations otherwise unchanged.
- Standalone mic test unchanged; use the running-player probe to distinguish audio routing from detection. Not yet verified on physical Android Auto hardware.

## 0.6.14 — diagnostic (not a latency fix)
- Player: `?latency=interactive|balanced|playback` selects the AudioContext hint, remembered on that browser; `?latency=default` returns to playback. Standalone `mic-test.html?latency=...` supports the same modes (default interactive).
- Separate calibration baselines and verified output profiles per Web Audio hint; Step 1 must be repeated for each mode. Old records remain untouched. The requested hint is shown in diagnostics and timing logs. Step 1/2 progress stays in the active card; inactive controls cannot cancel the test.
- The 38 vs 284 ms capture-loop discrepancy on the same phone motivates this experiment. It does not yet prove where the extra latency occurs. No one-button calibration or change of the default player hint. FPP plugin stays 0.5.0.
- Validation: syntax checks, storage isolation and UI state regression tests; physical phone and full browser integration tests still required.

## 0.6.13
**Hotfix: Step 1 no longer mistakes a speaker you just switched to for Bluetooth, and the stray Try again / Undo buttons are hidden.** Only the add-on changes; the FPP plugin stays 0.5.0. Source: Bill's real 0.6.12 run on Android 10 / Chrome: he turned Bluetooth off as instructed, tapped Step 1, and was told "looks like Bluetooth or a car, turn Bluetooth off."
- **Root cause.** Step 1's "is this Bluetooth?" check used the player's 20 s claim median (`preMicClaim`). That ring is not reset when the output changes, so if Bluetooth or Android Auto was on in the last ~20 s (exactly the Step 1 instruction: turn it off, then tap) the median was still >= 130 ms and Step 1 refused. The same stale value could come from the applied/held claim (`outLatMs`) in the fallback microphone path, and the page's early Step 1 check used the smoothed 25 s claim for the same reason. The 25 s smoother used for playback is unchanged.
- **Fix.** The claim ring and the smoother start afresh on a real output change (`noteRouteChange`, called on `devicechange` and when the output class flips). `preMicClaim` only uses reads from after that change (if fewer than 8, it falls back to the route probe). Step 1 itself decides from the **current** output reading (the route probe just before the mic), never from the 20 s median. If the output just changed, it waits a few seconds ("Checking the speaker...") and re-checks; it only refuses if the fresh reading is still >= 130 ms. The refusal message and the timing log include that fresh value, so a real Bluetooth connection can be told from a stale one.
- **UI:** "Try again" and "Undo" under Step 2 were visible before any measurement (`display:flex` on `.row` overrode the `hidden` attribute). They stay hidden until there is something to undo or retry.
- Tests: `test/step1-route-test.js` (15 s of Bluetooth at 300 ms, device change to speaker 53 ms, Step 1 after 2 s is not refused; still-on-Bluetooth is refused and the message has the fresh 305 ms). All simulated; not run on a real phone yet.

## 0.6.12
**Remember the verified timing for Bluetooth speakers and cars without a name, and a guided two-step Auto-sync.** Only the add-on changes; the FPP plugin stays 0.5.0. Source: Bill's real 0.6.11 test (Android 10 / Chrome 158, a Bluetooth speaker): Auto-sync measured 223 ms (Bluetooth loop 457, speaker loop 282, differential 175, + the speaker's own claim 48), Bill verified it by ear and tapped "Sounds right" at 223; the sync error stayed within 10 ms for 9 minutes (197 of 221 rows). Chrome claimed only 140-170 ms for that output (under-reports by ~70 ms). After a refresh it was back to Chrome's ~150 ms, because Chrome gives that output no name and 0.6.8-0.6.11 never stored a value for an unnamed output.
- **Unnamed outputs are remembered by a fingerprint** (`phonesync.unnamedVer.v1`, up to 5, newest first): route class (Bluetooth-sized claim >= 90 ms) + Chrome's 25 s smoothed claim when you verified + channel count, sample rate, baseLatency, and any label / groupId the browser gives. On load the player waits for a stable smoothed claim (>= 8 s of reads, outside the 3 s distrust window after a resume), then: same class and claim within 25 ms of a stored one -> the verified total is **restored automatically** (message, Undo, log line); same class but further off -> only a one-tap prompt **"Same speaker as last time? Use 223 ms / No"**, never applied by itself (Yes also stores the new claim as a second fingerprint). The phone speaker never uses this (0 is right there). A claim that flickers between two levels is compared by its long-window median. Reset Bluetooth compensation removes the profile in use. Several speakers / cars are told apart by their claim.
- **Auto-sync compares only with a claim of the same route class.** In Bill's run the claim before the mic was 53 ms (the phone speaker: playback had not reached Bluetooth yet), so the message said "170 ms apart" when the real gap was ~70. Now that case says "no Chrome Bluetooth reading to compare yet", still applies the measured total, and compares later, once playback has a stable Bluetooth claim (logged, and added to the message).
- **Guided Auto-sync UI:** two big numbered cards. Step 1 (phone speaker, once per phone): "Turn your phone's Bluetooth off (or unplug from the car) and turn the car radio down. This test uses your phone's own speaker and takes about 20 seconds. You only do it once on this phone." Step 2 (Bluetooth / car): "Turn Bluetooth back on or reconnect Android Auto / CarPlay, start the show, then tap Step 2." Each card has one button and a status line (not done / measuring / done with the result in plain words, e.g. "Your speaker is 223 ms behind; fixed" or "Chrome was already right; nothing changed" / the problem and what to do). Step 2 is locked until step 1 is done (with "Redo step 1"). Step 1 on a Bluetooth-sized output, or with too much background noise, refuses with the step-1 instruction; step 2 on the phone speaker says to reconnect Bluetooth / the car. After step 2: "Listen to the lights. Sounds right? [Remember this]" and Undo. All numbers, the method chooser, the WAV export and the mic-test link are under a collapsed "Details".
- **Review fix: 44.1 kHz capture against a 48 kHz graph.** The capture-timestamp path refused the capture when `MediaStreamTrackProcessor` delivered a different sample rate than the AudioContext ("processor rate differs"), so Auto-sync reported missed beeps although the mic heard them. The reference signal is now rebuilt at the capture rate (timing in seconds is identical; capture times stay per-chunk); a rate change inside one capture is still refused. Details show both rates.
- **Review fix: the claim after the microphone closes is checked before anything is applied.** After the mic closes Auto-sync waits for the claim to settle (the 3 s distrust window plus 3 s of fresh reads, `WebAudioPlayer.freshClaim`), records it next to the measured total, and does NOT apply when the route class changed or the post-mic claim differs from the pre-mic claim by more than 40 ms ("Output changed after the test, run Step 2 again"). When there was no same-route reading before the mic (Bill's 53 ms), the post-mic reading is used for the comparison (within 25 ms = confirmed). The post-mic claim is what goes into the unnamed-output fingerprint after an Auto-sync result. The timing log has pre-mic claim, post-mic claim and the applied total.
- A Step-2 run without a speaker baseline now says "do step 1" before looking at the readings.
- Tests: `test/capture-rate-test.js` (44.1 kHz capture vs 48 kHz graph and the reverse, all three signals, within 1 ms), `test/unnamed-profile-test.js` (Bill's case: verify 223 at claim 155, refresh at 150 -> restore, 300 -> prompt, phone speaker -> nothing; 5 profiles; same-class comparison with Bill's loops; the stable claim with a 142/170 flicker and the distrust window), `demo/autosync-browser.js --only unnamed` (the same in the page with reloads, Yes / No) and the guided-UI checks in `--only capflow`. All simulated; not run on a real phone yet.

## 0.6.11
**Measure the Bluetooth delay with the capture timestamps, once per speaker, and stop the claim from wobbling.** Only the add-on changes; the FPP plugin stays 0.5.0. Source: Bill's real mic test on Android 10 / Chrome 158 (0.6.10) and his Bluetooth timing log.
- **What the 0.6.10 test showed.** The microphone and self-hearing work (the "Chrome suppresses the phone's own chirps" idea is refuted on this phone). The capture-timestamp loop (time from the scheduled start of the sound to the capture of it, `MediaStreamTrackProcessor`) read **speaker 38 ms, Bluetooth 332 ms, difference 294 ms**, the same for every signal. The old graph-clock detector was biased on Bluetooth (sweep120: 285; the others 325). While the mic is open Chrome's own delay claim is nonsense (outputLatency 8 ms: call mode). Normal-playback claim was ~298-317 ms, within 10-20 ms of the 294.
- **Auto-sync's primary method is now the capture-timestamp loop** (when the browser has `MediaStreamTrackProcessor`; otherwise the old method, unchanged). It plays two different signals (sweep400, noise500), requires them to agree within 10 ms, and uses the old graph-clock detector as a fallback and a cross-check (it must land within 50 ms or the confidence drops to "ok").
- **One-time per-phone speaker baseline** (Auto-sync box, Step 1, Bluetooth off): saved under a strict key (output name, sample rate, microphone settings; `phonesync.capBase.v1`). After that, every Bluetooth or car measurement is one tap. A baseline is refused if the speaker was connected to Bluetooth (loop over 400 ms or Chrome's claim over 130 ms).
- **Chrome's claim is never read while the microphone is open.** The player records its claim all the time (`preMicClaim`); when Auto-sync opens the mic the applied latency is **frozen** at that value (or at the verified total), so the music does not move to the call-mode 8 ms. The measured total is compared with the claim captured **before** the mic opened. Within 25 ms: "Chrome's estimate is already right, nothing changed" (automatic mode kept, recorded as confirmed). Otherwise the measured total becomes the verified total (calibrated mode), with a message "Measured X ms of delay; Chrome said Y ms", **Undo**, and a log line with measured / claim / difference. "Sounds right, remember this" is still the final authority.
- **Total = differential + the speaker's own claim.** The Bluetooth loop minus the speaker loop (294 ms for Bill) is only the EXTRA delay of the Bluetooth path; the phone speaker itself has a claim (~30 ms) that the total includes, so the applied total is 294 + 30 = ~324. Both numbers are logged and shown in Details.
- **Robust automatic-mode claim (fix for Bill's timing log).** The log showed Chrome's Bluetooth claim flickering 281 <-> 310 ms every ~2 s, the engine applying 282 at song start and then 315, a 21 ms read right after the page came back, and "claim changed 305 -> 339: FOLLOWED". Now, in automatic mode: the claim is the median of the last 25 s; on a Bluetooth route (claim >= 100 ms) any read under 100 ms is ignored (accepted as a route change only if it stays low for 10 s); every read in the 3 s after a resume / page-visible / audio clock jump / device change / mic close is ignored; a step is followed (re-anchor + seek) only when the last 6 s differ by more than 30 ms for 10 s in a row; the held value starts the next song; the first 12 s of a fresh window follow the median freely (the browser's first reads are often not its final claim). **Consequence:** a genuine Bluetooth connect (claim +100 ms) is now followed after ~13 s instead of ~5 s; `test/watchdog-test.js` allows 16 s. Ignored reads are logged and counted (`claimIgnored`). A real device change clears the held claim; calibrated mode is unchanged.
- Car: works on Bluetooth and Android Auto the same way; the phone-to-car delay can differ from drive to drive, so measure again each drive (one tap).
- Tests: `test/capture-flow-test.js` (decision with Bill's numbers, the 25 ms rule, refusals; the claim hold with the sound staying in sync while Chrome says 8 ms; the flicker, the 21 ms read, a blip, a persistent step, song start, route change, calibrated), `demo/autosync-browser.js --only capflow` (the whole flow in the page with a simulated room: baseline 38 ms, Bluetooth 332 ms, apply / confirm / Undo). All simulated; not run on a real phone yet.

## 0.6.10
**Prove the microphone hears the chirps before tuning anything else.** Only the add-on changes; the FPP plugin stays 0.5.0. Source: a fourth review (ChatGPT, on 532d339). Its thesis: 0.6.5-0.6.9 tuned stage 3 (measuring the delay) and stage 4 (compensating) without ever showing, on Bill's phone, stage 1 (the microphone delivers real samples) and stage 2 (the phone's own chirps are recognisable in them). Android echo cancellation / noise suppression / auto gain, a call-mode audio path, or a speaker or microphone filter could be removing exactly the 120 ms chirps. Nothing here changes how Auto-sync decides or applies anything; it adds the means to look.
- **New stand-alone page `mic-test.html`** (linked under Details on the player page and in the `?debug=1` section; needs https like Auto-sync). It does not use FPP, the show, the sync engine, Bluetooth offsets or the watchdog and applies nothing. Tests: record your voice with a level meter; **listen for external chirps** (record only; a second phone opens the same page and presses *Play test signal*); **self-play** (plays through this phone's current output and records, with a note to run it with Bluetooth off and on). Each run shows a waveform, a spectrogram, the four stages separately (1 samples received, 2 signal recognised, 3 delay measured, 4 applied = N/A here), a per-signal row (FOUND / MISSING / REJECTED with the reason, beeps matched, peak/noise, SNR), the microphone settings the browser actually granted (`track.getSettings()`), a WAV download and a copyable text report.
- **Three selectable test signals**, shared by the mic test and Auto-sync (`?signal=` on the player page; the default is unchanged): `sweep120` (120 ms, 800-5500 Hz, bit-identical to 0.6.9), `sweep400` (400 ms, 400-3000 Hz) and `noise500` (500 ms coded noise 300-4000 Hz, matched-filter detection; built from 2 Hz-spaced sinusoids with fixed random phases, so two phones with different sample rates play and expect the same sound). The mic test can compare all three in one run (about 30 s).
- **Strict microphone request** (mic test option, `?mic=strict` for Auto-sync): echoCancellation / noiseSuppression / autoGainControl asked as `{exact:false}`. A refusal (`OverconstrainedError`, with the constraint name) is reported, then the normal request is used and what was granted is reported. A permission refusal is never mistaken for a constraint problem. Auto-sync's Details line `test signal` shows the signal, the request outcome and the granted flags.
- **Bug (review item): the recorder worklet was registered again on every recording.** `startRecorder` called `audioWorklet.addModule()` with `registerProcessor('xl-rec')` each time on the same long-lived AudioContext. The Web Audio spec forbids a second registration of one name in one context (`NotSupportedError`), and a browser that enforces it silently dropped to the ScriptProcessor recorder, which calibration rejects ("recorder not precise") on the second and later recordings. Chrome 156 desktop does NOT enforce it (three consecutive `addModule` calls all resolved), so this did not reproduce there; Android Chrome 158 is unverified. Fixed regardless: the module is loaded once per AudioContext (`workletReady`, a promise per context; a failed load is retried; an "already registered" error counts as registered). Shown with a spec-strict `addModule` stand-in: 0.6.9 -> worklet, fallback, fallback; 0.6.10 -> worklet x3, one `addModule` call.
- **Bug (review item): the capture-timestamp (MediaStreamTrackProcessor) analysis only ran after the primary detector had succeeded**, so a failed or damaged run, the case we most need to understand, reported nothing. It now runs first and independently, and is reported even when the primary detection fails or the recording is damaged; only the "graph minus capture" figure needs the primary result. Firefox (no MediaStreamTrackProcessor) is reported as unsupported, not as an error.
- Tests: `test/signals-test.js` (all three signals found in clean, noisy, echoey and babble captures at 48 and 44.1 kHz in every combination, not found in noise or silence, not mistaken for each other; stage-1 statistics; spectrogram), `demo/mic-test-browser.js` (the page in headless Chrome with a simulated room, the duplicate-registration fix against a spec-strict `addModule`, strict-constraint handling, a dead microphone, a Firefox-like browser) and a new `autosync-browser.js --only capindep` case. Not run on a real phone: whether Bill's phone hears its own chirps is exactly what the new page is for.

## 0.6.9
**One compensation controller, and nothing unverified survives a refresh.** Only the add-on changes; the FPP plugin stays 0.5.0. Both points come from a third review (ChatGPT, on 1bfcf2b); each was checked against the source first (all confirmed).
- **Calibrated mode holds the verified TOTAL.** "Sounds right, remember this" now puts the player itself (`WebAudioPlayer`, not page timers) into calibrated mode: the applied output latency is the verified total (browser-reported delay + your change) and stays there whatever Chrome's claim does later. Your change on top is folded into the total (the sound does not move). Until then the player is in automatic mode and follows Chrome's number as before. In 0.6.8 the residual was recomputed only at playback start or on a device event, so a claim that moved mid-session (300 -> 135 ms, a 165 ms error) was followed even after you had verified by ear. Simulated with a fixed 300 ms physical latency: claim 135 -> 300 and 300 -> 135 now both end at 0 ms error in calibrated mode with no seek; automatic mode follows the claim as before (300 -> 135 leaves 165 ms: that is what the verified total prevents).
- **Real route change vs claim change.** A claim change is only logged ("HELD by verified total" or "FOLLOWED"). A real route change (a device event outside Auto-sync's microphone window, or a changed set of output names) switches to that output's verified value if there is one, otherwise back to automatic at 0, with a message, Undo and a log line. Verified values are now keyed by the output names alone (0.6.8 appended a "#bt/#local" class that came from Chrome's movable claim; old keys are still found).
- **Unverified changes are session-only.** 0.6.8 wrote every +/- tap to `phonesync.offsetMs.webaudio` and restored it on refresh, so a temporary +165 survived a refresh even after Chrome's claim was right again. Now a Web Audio change is not stored; only the verified total (`phonesync.verified.v1`) survives. The old key is deleted once and logged. Decision: the phone-speaker offset does not persist either (0 is right there; nothing persists unless verified). The standard `<audio>` player (iPhone) keeps remembering its offset: it has no delay estimate that can move.
- **Detector window = accepted limits.** The beep search used to start 300 ms before the claim while Auto-sync accepts residuals down to -600 ms, so some legitimate negative results were invisible to the detector. `XLCal.LIMITS` is now the one source for the accepted range and the search window (`searchWindowMs`, which accounts for the microphone delay and never gets narrower than before). The chirp signal and the measurement formulas are unchanged.
- **Timing log rows** now show `mode` (automatic / calibrated), `verified` total, `browser-claim`, the derived `residual` (verified total + change - browser claim) and `user` (your change on top), next to APPLIED.
- "Back to verified" replaces "Reset to 0" while calibrated; Reset audio clock keeps the verified total; Reset Bluetooth compensation returns to automatic at 0.
- Tests: `test/compensation-test.js` (the review's scenarios, calibrated vs automatic, window vs limits), browser tests `--only verified` / `byear`, `demo/offset-persist.js`. All simulated; not run on a real phone.

## 0.6.8
**Stop storing guesses: one compensation value, verified by ear.** Only the add-on changes; the FPP plugin stays 0.5.0.
- **Note on 0.6.7:** the pushed 0.6.7 add-on was built from an out-of-date copy of the web files (`phonesync/app/www` was not re-synced), so the 0.6.7 "stabilize pass" (no automatic route changes, change log with reasons, Reset audio clock, WAV export, baseline key) never reached phones. 0.6.8 ships all of it.
- **The Bluetooth latency lock is OFF by default and nothing unverified is stored.** A second review reproduced, with the real player code, that 0.6.7 could lock (and on reload restore) a WRONG first reading: Chrome first says 135 ms for a 300 ms speaker, later says 300, the lock keeps 135 = 165 ms off, which matches the report. Now the player follows the browser again; `?lock=1` turns the in-session lock on as an experiment, and every time the browser disagrees with the locked value by more than 30 ms it is logged. Values stored by 0.6.7 are deleted on load.
- **"Sounds right, remember this"** (Timing panel) saves the by-ear verified total for the current output: the compensation the player applied then plus your offset. On the next load or a real device change the offset is set so the total is the same again (offset = verified total - what the browser says now), with a message and Undo. Only for an output with a device name: an unnamed output ("unnamed#bt") is never saved or restored, so different speakers and cars cannot share a value.
- **One compensation value:** Auto-sync measures against the latency the player is applying right now (not a fresh browser reading); Details shows both.
- **Negative results are allowed:** the "Bluetooth is never early" rule is gone. Auto-sync measures what is LEFT after compensation, which is negative when the phone over-compensates. Only detector quality rejects a reading.
- **A delay that changes during the beeps is refused** (e.g. a 165 ms step halfway: 0.6.7 returned one mixed value around 433 ms). Details and the message now say whether the beeps were **not detected** or **heard but the measurement was rejected**.
- **Separate resets** in the timing log: Reset sync (position/drift), Reset audio clock (new AudioContext + timestamp history), Reset Bluetooth compensation (lock, latency history, remembered value for this output), Reset all. None of them change your offset.
- **Timing log rows** now show every compensation component: browser reading (raw), locked value, APPLIED, your offset, the show-wide global offset, and the latency source.
- Tests: fault injection for a wrong first reading, a wrong stored value and a mid-recording 165 ms step (`test/fault-injection-test.js`, `test/webaudio-player-test.js`); browser test `--only verified`. All simulated, not on a real phone.

## 0.6.7
**Bluetooth delay no longer drifts mid-session (Android), plus an on-page timing log.** Only the add-on changes; the FPP plugin stays 0.5.0. At a stable delay nothing changes (same numbers as 0.6.6 in simulation).
- **Report (Android 10, Chrome, Bluetooth speaker):** right at 0 at first, a while later about +165 ms is needed, and a page reload goes back to 0.
- **Cause (code, reproduced in simulation, not yet seen in a real log):** the player works out when a sample is audible from the output latency Chrome reports, re-reading it all the time and starting afresh after any 3 s of silence (every song change). A persistent change of more than 30 ms was followed. The engine's own "sync error" is measured with that same number, so if Chrome re-reports a delay 165 ms lower while the real Bluetooth delay is unchanged, the sound ends up 164 ms off while the engine reads +2 ms. A reload makes a new audio context, hence 0 works again.
- **Fix: the Bluetooth delay is locked for the session.** On a delay of 90 ms or more the first stable reading (15 reads within 40 ms) is locked. Later jumps of more than 30 ms are ignored and written to the log; small drift still refines it. The lock is released on a real change: a device-change event (not while Auto-sync opens the microphone), a suspended-and-resumed audio context, an audio clock jump, the reading staying below 90 ms for 4 s (speaker switched off), or a new listening session. `?lock=0` turns the lock and the stored value off (to compare).
- **The locked delay is remembered per speaker across reloads.** A reload used to start from Chrome's *fresh* claim, which can differ from load to load. Now the locked Bluetooth delay is stored on the phone (key = the output names + "Bluetooth") and a later load starts from the stored value; Chrome's fresh claim is logged next to it (event "session start: fresh claim X ms, stored Y ms", and the "load:" line) but not used. Your +/- fine-tune applies on top, unchanged. If the speaker's name is unknown (Chrome hides device names without microphone permission) all Bluetooth outputs share one stored value: switch speaker mid-page and the lock re-measures (device change); on a new page load with a different speaker tap **Re-measure delay** (Timing log card) to clear it.
- **Latency reads are cleaner:** the audible time comes from the last valid `getOutputTimestamp` (extrapolated for up to 10 s when one read is invalid) before falling back to `outputLatency + baseLatency`, and the two sources keep separate histories instead of one mixed median.
- **Keep-alive also inside the Web Audio graph:** the same inaudible tone (-68.7 dBFS) now plays into the show's output as well as the `<audio>` element, so the Web Audio output is not silent between songs (Chrome may otherwise close and reopen a Bluetooth stream with another delay). `?ka=0` still turns it off.
- **Auto-sync (Beta) can no longer change your timing.** It measures and suggests ("looks about +N ms off, nothing was changed"); it does not call the timing setter or the per-speaker memory. (Hosts/tests: `?autoapply=1` restores the old apply behaviour.)
- **New: "Timing log (for drift)"** under the sync meter. Every 2 s for the last 10 minutes: outputLatency, baseLatency, the latency from getOutputTimestamp, the raw reading now, the **CLAIM** the page applies, the locked value, engine error, rate, drift, counters (latency steps, ignored changes, clock jumps, stalls, resumes, seeks, self-repairs), page visibility, song, clock path, and event lines (song change with claim/raw/out/base/clock path, latency step with re-anchor and seek, ignored change, lock/release, device change, page hidden/visible). The card also has **Re-measure delay**. **Copy log** copies it (select-and-copy fallback on plain http).
- **Stabilize pass (after an independent review and a second opinion):**
  - **Nothing changes your timing by itself any more.** The 2-second check that guessed "phone speaker vs Bluetooth" from the reported delay (under/over 90 ms) used to set 0 or restore a saved value. A delay number is not a device identity, so it now only writes a line in the timing log. Only a real browser device-change event (not the one caused by Auto-sync opening the mic) may restore the timing you saved for that output, with a message and Undo.
  - **Every timing change is logged with its reason** (manual, reset, route/device change, Auto-sync, undo, latency step, clock reset) in the timing log, which has a Copy button.
  - **Timestamp and fallback latency stay apart.** The two ways of reading the output delay never share a history; if the source switches the log says so with the size of the difference, and for 3 s the previous value is kept so a switch alone can't move the music.
  - **Saved microphone baseline is only reused for the same capture path** (engine, recorder, sample rate, echo/noise/gain flags, channel count, mic device). Anything else, or a baseline saved by an older version, is refused and Auto-sync says why.
  - **Save last mic recording (WAV)** in Auto-sync Details: a local download of the raw recording from the last run so real captures can be analyzed. Nothing is uploaded.
  - **Reset audio clock** button in the timing log: builds a new AudioContext without a page reload (keeps your timing offset, resumes listening).
  - Wording: no more claims that the phone already corrects for Bluetooth speakers or cars; the help says Chrome only estimates those and they may need tuning by ear.

## 0.6.6
**Auto-sync diagnosis: why the beeps were wrong on Android.** Only the add-on changes; the FPP plugin stays 0.5.0. Nothing new is applied automatically.
- **The "Bluetooth speaker / car (+260 ms)" button is gone.** On the same phone and Bluetooth speaker, timing **0** is right (even next to the FM radio), so the button pushed people about a quarter of a second off. Start at 0 and use +/-5 and +/-50 only if needed. A saved timing of exactly +260 (it can only have come from that button) is reset to 0 once, and the per-speaker memory from 0.6.5 is cleared. No playback or latency code changed between 0.6.4 and 0.6.5, so the +265 needed in 0.6.4 most likely came from the phone's audio state after an Auto-sync run (opening the mic changes the output path, see below), not from a code fix.
- **Found:** opening the microphone changes the phone's audio path. Real Android 10 run: the output delay Chrome reports fell from 196 ms to 39-60 ms the moment the mic opened (and stayed there until it closed), so the beeps measured a different path than the music plays on. Chromium's source shows why: on Android 11 and older every mic open selects a "communication device", and the default choice starts Bluetooth SCO (call mode) when a Bluetooth headset/speaker is connected; with voice processing on it also switches the phone to MODE_IN_COMMUNICATION. Auto-sync already refused these runs ("audio route changed"); that stays.
- **The phone's own microphone is opened directly** when it is already known (permission given before), instead of opening the default microphone first, which on Android 11 and older can start Bluetooth call mode by itself.
- **New in Details, informational only:** "capture times" times the same beeps with Chrome's estimated capture time of each mic buffer (MediaStreamTrackProcessor, where supported) beside the Web Audio clock, and shows the difference; "call-mode shift" shows how far the output delay moved when the mic opened and what the reading would be corrected for it. Neither is used to set the timing until real-phone runs show they match the by-ear values.

## 0.6.5
**Timing is now set by ear first; Auto-sync is Beta.** Only the add-on changes; the FPP plugin stays 0.5.0.
- **Big one-tap buttons: "Phone speaker (0 ms)" and "Bluetooth speaker / car (+260 ms)"**, then +/-5 and +/-50 to fine-tune, with the hint "listen to the drum hits: one hit = in sync". The +260 comes from a real phone: Chrome reported ~190-310 ms for a Bluetooth speaker and about +265 more was still needed by ear. **+ means this phone plays EARLIER** (sound is late: tap +); the slider is labelled "- plays later | plays earlier +".
- **Each speaker remembers its own setting** (phone speaker vs Bluetooth/car). When the phone switches output, the saved value for that output comes back (with Undo); leaving Bluetooth without one resets to 0. Chrome's Bluetooth delay claim varies run to run, so only two classes are used (local / Bluetooth).
- **Show-wide offset is documented and visible:** `global_offset_ms` (positive = every phone plays earlier) is explained in DOCS.md section 5 and shown on `status.html` and in `status.json` (`globalOffsetMs`). Start at 0; measure it once with a phone on its own speaker (timing 0) next to your radio or street speaker.
- **Auto-sync (Beta), beeps only for visitors.** The show-relative "listen to the radio" method is hidden from the normal page (visitors do not hear the FM; their reference is the lights); it stays for hosts at `?debug=1`. On Bluetooth the beeps are used only *differentially*: step 1 measures this phone's own speaker with Bluetooth OFF (saved on the phone), step 2 (Bluetooth on) takes the difference. Without the step-1 baseline nothing is applied on Bluetooth. An answer that says Bluetooth is *earlier* than the phone speaker is still refused. The result is capped at "ok" and labelled Beta: always check it by ear.
- **Longer search window for slow outputs:** the beeps are searched up to 2 s after the expected time (before: 1.2 s) and the recording is 1.2 s longer. In simulation, extra delays of 600 and 900 ms are now measured to within a few ms (601 and 898 ms raw). *Details* lists the other candidate alignments ("other peaks") so a real-phone screenshot shows whether a second, later peak existed.
- **Show-relative fixes (host/debug):** two halves that agree within 15 ms (was 4) are accepted (77 vs 72 ms used to fail); a song's start or last 19 s makes it wait for the next song instead of failing.
- **Not proven on a real phone:** the differential Bluetooth Auto-sync. Real Android 10 data before this release: Bluetooth loop 492 ms vs phone speaker 496 ms although the delays differ by far more, so the detector was catching something that does not move with the route. The long window may or may not fix that; if not, the result is refused or labelled Beta, never silently applied.

## 0.6.4
**Show-relative ("Show speakers only") fixes after the first real-phone run.** Only the add-on changes; the FPP plugin stays 0.5.0.
- **One tap now takes up to 4 captures by itself** (about 13 s each) and stops as soon as two agree within 20 ms, so you no longer repeat it by hand. It only changes the timing when two captures agree; each failed capture says why in *Details*.
- **Details for this mode are now its own** (before: "engine null", "tries x", "mic delay assumed", "Bluetooth no" were mislabelled beep fields). It shows each capture's result or the reason it failed, the show-peak and phone-peak strengths, the agreement spread, whether the output looks like Bluetooth (from the measured output delay: 306 ms is Bluetooth), and states that the microphone delay is **not used** (confidence: "mic: not used").
- **Fixed a false "two sources" answer:** with only the radio audible, the leftover of the radio's own peak 4 ms away was taken for the phone and could have said "already in sync". Anything within 12 ms of the show's peak is now only accepted by the separate "adds to the peak itself" test.
- **Simulation used periodic music** (it repeats every second, so copies of the show are ambiguous) and the simulated phone's output was not connected after the first second. Both fixed in the test rig (`tools/make-nonperiodic-media.py`); with realistic music the simulated phone 230 ms late behind a radio 20 ms late now measures 196-211 ms (true 210) and applies about +205.
- **Still not proven on a real phone**: the first real run (radio and speaker close together) gave one reading of -42 ms and two failures. Try it again with this version and send *Details*.

## 0.6.3
**Auto-sync: Bluetooth honesty, show-relative first, and a bug fix.** Only the add-on changes; the FPP plugin stays 0.5.0. This includes everything in 0.6.2 below (0.6.2 was only on GitHub for a few hours and had the first bug listed here: if you were offered it, install this one instead).
- **Bug fixed (0.6.2 only):** the microphone check ran *after* the mic was stopped, and a stopped track is always "ended", so clean runs were rejected with "the microphone stopped or switched". The mic's state and id are now read before it is stopped; the output-route check and applying the timing still happen after it is closed. Tested with Chrome's real `getUserMedia` (`demo/mic-track-state-test.js`): clean run accepted, early-ended mic, changed mic id and a 70 ms output shift still rejected.
- **Bluetooth / car outputs: the beeps no longer set the timing.** If the phone itself reports 130 ms or more of output delay, the beeps are shown but never applied. An answer that says the sound is *early* (below -30 ms) is rejected with "tune by ear" (Bluetooth is never early). Real phone (Android 10 + Bluetooth speaker) gave -180 and -115 ms, both "high": the chirp cannot tell a slow mic path from the speaker's delay error.
- **Confidence is the spread of independent readings.** Two readings must agree within 25 ms (15 ms in show-relative mode); "high" needs 10 ms or less and a verified route; the +- shown is never smaller than the real spread; readings and spread are listed in the message, Details and `status.json`. Voice processing left on by the phone, an unverified route or an assumed mic delay all cap it at "ok".
- **The one Auto-sync button is show-relative first.** When the show is playing and the phone can hear the show speakers (or an FM radio) and its own sound, it listens to both for about 12 s, mutes itself for the second half, and takes the arrival difference: no mic delay and no output-latency assumption. It needs two agreeing captures. If it cannot hear both separately it says why and falls back to the beeps. *Details -> Choose the method yourself* has "Show speakers only" and "Beeps only". The show-relative method is **Beta and not validated**: with the test rig's music it did not measure correctly even in simulation (it refused rather than applying a wrong number), and it failed the earlier real-audio-loop test. Expect the fallback to the beeps (which on Bluetooth only shows a number) until it is proven on a real phone.
- **Old saved microphone delays are discarded** (the 0.6.1 value measured with an unsound method, e.g. 360 ms). The "Microphone delay" step is now "phone baseline", only used for the phone's own speaker or a wire (never Bluetooth), and the saved value shows the output claim and whether voice processing was on.
- **Microphone settings are shown** (echo cancellation / noise suppression / auto gain / latency / sample rate / device) for both the beeps and the baseline, plus the output delay claim used, in Details and `status.json` (`calSettings`, `calSpreadMs`). The page asks again if the phone keeps voice processing on.

## 0.6.2 (superseded by 0.6.3: do not use)
**Auto-sync safety release after an outside audit.** Only the add-on changes; the FPP plugin stays 0.5.0. Each audit claim was checked against the code first (see `docs/20`, section "The audit").
- **Audio route watch.** Opening the microphone can flip a Bluetooth speaker from music mode to call mode (different delay), and back when the mic closes. The page now opens the mic first and lets it settle (1.2 s) before any beep, watches the output delay the browser reports (before the mic, mic open, during every attempt, after the mic closed) and device-change events, and **refuses the result** if the output delay moved by more than 40 ms, jumped during the beeps, the mic track was lost, or a device change arrived during the beeps. Browsers cannot always see such a switch: that remains a limit.
- **The timing is applied last**: after the microphone is closed, the route is re-checked, the test was not cancelled and the player is still on the same sound engine.
- **Two agreeing readings are always required** (it no longer trusts a strong first reading, and one good plus one failed reading is not accepted). Up to three tries; the closest agreeing pair (within 30 ms) is used.
- **Separate confidences** in the result: beeps (signal), route (stable / changed / unverified), microphone delay (measured / reported / assumed). "High" now needs a stable verified route and a *measured* microphone delay; otherwise the result says "estimated".
- **Recording fix.** Overlapping microphone chunks were copied whole at the wrong place (a `RangeError` or audio shifted by the overlap); they are now trimmed. A damaged recording (a gap over 40 ms, or more than 80 ms of gaps) is rejected instead of only lowering the score.
- **Fallback recorder never applies.** Without AudioWorklet the ScriptProcessor timestamps (`playbackTime`, an output time) are not accurate, so the result is shown but nothing is changed.
- **Microphone delay no longer adds `baseLatency`** (an output-side figure) to the track's reported latency.
- **Ambiguous peaks are refused:** if a second, clearly separate alignment of the whole beep pattern is nearly as strong (an earlier one at 40 % or more), the measurement is rejected.
- **Small corrections are kept** when the microphone delay is measured (dead zone 15 ms instead of 30 ms).
- **Timing is also remembered per output** (by device names the browser exposes, plus a coarse delay class). When the output changes and a saved timing exists for the new one, it is used (with Undo); otherwise you get the "tap Auto-sync again" hint.
- **Diagnostics** in *Details*, `status.json` and `/status.html`: route state and the output delay at each stage, device-change events, recorder kind, overlaps/gaps, confidences, why a result was held.
- Housekeeping: timers are cleaned up if a test fails midway.

## 0.6.1
**Auto-sync fix for slow microphones (Android + Bluetooth), HTTP->HTTPS redirect, and updates through HA.** Only the add-on changes; the FPP plugin stays 0.5.0.
- **Bug:** on Android Chrome with a Bluetooth speaker Auto-sync set 300+ ms and sounded clearly worse. The chirp cannot tell a slow *microphone path* from a late speaker, and 0.6.0 assumed the microphone adds 25 ms. Now: *Adjust timing -> Microphone delay -> Measure this phone's microphone* (one time, Bluetooth off, phone speaker) measures it and saves it on the phone; Auto-sync subtracts it. Until it is measured, an answer over 150 ms is **held back** (nothing is changed) and the page says why. An answer over 250 ms with no Bluetooth/car sign is refused.
- **Readout:** *Adjust timing -> Details* shows raw loop, engine claim, residual, microphone delay used (and whether measured/reported/assumed) and what was applied. The same numbers are in `status.json` (`calRawMs`, `calClaimMs`, `calResidualMs`, `calInMs`, `calSrc`, `calAppliedMs`) and on `/status.html`.
- Plain `http://` on the https port now redirects to `https://` (nginx error 497).
- **Install and update from GitHub:** this repo is now a Home Assistant app repository (`repository.yaml`, folder `phonesync/`). Add `https://github.com/bcarriveau/xlisten` under *Settings -> Apps -> Install app -> menu -> Repositories*; updates then arrive on HA's Update button. Options must be entered again once (see docs/19). `/media/phonesync` is untouched.

## 0.6.0
**One-tap Auto-sync (microphone) and HTTPS.** Only the add-on needs updating; the FPP plugin stays 0.5.0 (nothing in it changed).
- **Auto-sync timing** button (in *Adjust timing*): the phone plays 8 short chirps through the same output as the show (speaker, Bluetooth, car), listens with its microphone, finds the chirps with a whitened cross-correlation and sets the timing offset for you. It shows a confidence (high / ok / low), tries twice when unsure, never changes anything on low confidence, and has *Undo*. Works for Bluetooth/car outputs because it measures what actually comes out. Accuracy is about +-15-20 ms (the phone's microphone delay is an assumed 20-25 ms, not measured); inside +-30 ms it says "already in sync" and keeps 0.
- **Needs the secure link.** Browsers only give a page the microphone over https. On plain http the button explains that and links to the https address (`config.json`). Listening itself still works on http.
- **HTTPS option `domain`** (e.g. `yourname.duckdns.org`) and `ssl: true` by default. The app reads `/ssl/fullchain.pem` + `/ssl/privkey.pem` (the Duck DNS app writes them, DNS-01, no port forwarding). It checks the certificate matches `domain`, warns under 14 days left, falls back to http if the files are missing. `/config.json` and a "Secure link" line on `/status.html` show the state.
- **Experimental "listen to the radio / speakers"** mode (under *Experimental*): works in simulation but failed in the real-audio-loop test, so it refuses rather than guess (changes nothing when unsure). Use the own-chirp button.
- New: `tools/make-marker.js` (a 24 s marker file for FPP), `docs/19` (DuckDNS + UniFi guest DNS, one path), `docs/20` (how it works, what was tested).
- Fixed docs: the DuckDNS certificate is for `<yourname>.duckdns.org` exactly (not `show.<yourname>...`).
- Tests: `test/calibrate-dsp-test.js` (simulated), `demo/autosync-browser.js` (headless Chrome; `--rig` = real Chrome audio through a private PulseAudio loop with a measured ground-truth delay), `demo/autosync-https.js` (the real add-on image over https + the real audio loop).

## 0.5.1
Smoother target, calmer playback rate, and song changes with the screen locked. **Only the add-on needs updating; the FPP plugin stays 0.5.0** (nothing in it changed that you use with the add-on).
- **Why the show timeline had ~13.5 ms rms residual** (documented in the FPP 9.5.3 source, confirmed on a real fppd): fppd computes the media position from SDL's queued audio and a 2048-frame buffer, so it reports a 46.44 ms staircase (uniform +-23 ms = 13.4 ms rms). That is FPP's own resolution, not Wi-Fi. The 9.9 s gap with no callbacks is FPP not playing media then (song change / pause), inferred.
- **Server: 30 s line fit** (`--timeline-window-ms`) of the relayed position, with a step detector (a real +25 ms change is followed within about 1.5 s). Simulated: server error vs truth p50/p95 1.1/2.9 ms (3 s fit) -> 0.4/1.2 ms (30 s). Simulated with fppd's 46.44 ms staircase: residual 13.5 ms rms (Bill's real run 13.56), frame-to-frame jump 23 ms rms raw -> 0.04 ms rms sent to phones. Status page shows both.
- **Phone rate hunting (+-0.5 %) reduced**: median -> EMA filter (fades out for big or fast errors), gain schedule (small errors over 12 s, >=12 ms over 3 s), exit deadband 1.5 ms, slew limit 0.3 % for small errors, drift integrator 0.02 -> 0.006. **Simulated** (14 ms rms target jitter, 10 min): rate std 774 -> 233 ppm, max deviation 3526 -> 464 ppm; with outputTimestamp +-10 ms 2002 -> 219 ppm. Cost: audible rms 1.4 -> 2.7 ms (p95 2.7 -> 4.6). Real errors still fixed quickly (+25 ms step back under 8 ms in 4.7 s). iOS profile effectively unchanged.
- **Song change with the screen locked** (best guess, not tested on a real phone): the next song is started by websocket/decode/audio events and a Worker timer instead of only the throttled 1 Hz timer; louder keep-alive tone (-68.7 dBFS; `?ka=0|1`, `?kaLevel=N`); next file decoded right after a song ends; uncached file is fetched and joined mid-song in sync; iOS gets a second looping inaudible element. Simulated with timers throttled to 1/min: 0.1 s (cached) / 3.1 s (uncached) / 5.2 s (slow Wi-Fi) vs waiting for the next throttled tick before.
- Status page: song-change `wakes` and `worker timer` per phone; relay raw/target step lines.
- New tests: `test/rate-hunting-test.js`, `test/screen-lock-test.js`; `relay-jitter-test.js --quant`. Docs: `docs/17`, `docs/18`.

## 0.5.0
Timing from the show Pi no longer depends on how late Wi-Fi delivers it. **Update the FPP plugin too** (both sides must be 0.5.0 for this; either side alone still works as before).
- **Relay protocol v2** (plugin -> add-on): every packet carries the FPP send time, a sequence number, a boot id and a per-song instance id. The add-on syncs its clock to the Pi's (two-way pings, about 2 small packets/s), so it uses *when FPP sent* a position rather than when it arrived, and fits the show timeline over the last 3 s with outlier rejection. Duplicate, out-of-order and stale packets are dropped; packet loss and fppd restarts are counted. An old plugin (or `ForwardProtocol = "1"`) keeps the old arrival-time behaviour. Details: docs/16-psyn-v2.md.
- Status page: new **FPP relay** block: protocol, FPP clock sync (rtt, offset, ±uncertainty, skew), lost/reordered/duplicate/stale packets, and the timeline jitter by arrival time vs by FPP clock.
- Simulated Wi-Fi test (`test/relay-jitter-test.js`: 2-10 ms base delay, 10 % spikes of 50-200 ms, bursts, a 1.2 s hold every 13 s, 1 % loss; **a model, not Bill's network**): server timeline error vs ground truth, 60 s per mode — v1/arrival time: p50 9.4 ms, p95 112 ms, 124 needless re-anchors (each one makes every phone seek), and one late packet from before a seek threw the timeline back 30 s; v2/FPP clock: p50 0.4 ms, p95 7.1 ms, max 13 ms, 0 needless re-anchors. (An earlier run of the same test: v1 p95 167 ms / 130 re-anchors, v2 p95 3.5 ms / 0.)
- Checked in a real FPP 9.5.3 fppd (Docker), installed through the Plugin Manager API from the public pluginInfo.json: v2 negotiated, clock synced, no packet loss on the local link.
- Phones: **clock offset by weighted regression** (offset + clock skew + uncertainty) over the low-round-trip samples instead of the single best one; the 0.4.2 step detection stays. Simulated (rtt 8-60 ms, server clock +150 ppm): offset error p50/p95 0.79/1.83 ms vs 1.43/3.85 ms before. The phone page shows ±uncertainty and skew.
- Phones: **watchdog budget**: at most 3 audible re-anchors per 5 minutes across all reasons; beyond that they are "soft" (state reset, no forced seek) with a doubling backoff. Status page shows budget left / soft count / backoff.
- Docs: the Bluetooth/CarPlay preset in docs/09 had the wrong sign; it is **+220 ms** (a positive offset plays audio earlier, as the "cars are usually late: tap +" hint says).

## 0.4.2
Self-healing: everything a page reload used to reset is now reset by the player itself, and the status page says when it did.
- **Watchdog re-anchor** (the in-page equivalent of a reload: forget learned drift / seek leads / latency history / filters, rebuild the audio schedule with one seek). Fires on: error stuck above 20 ms for 12 s (`stuck-error`), playback rate pinned near its limit for 15 s (`rates-pinned`), error of one sign and >10 ms for 30 s, or 15 s when the learned drift looks implausible (`one-sided`), a server clock step (`clock-step`), the audio context clock disagreeing with the wall clock (`ctx-jump`), a persistent output-latency step (`latency-step`), element stuck seeking 6 s (`seek-stuck`) or loading 20 s (`load-stuck`).
- Clock offset: samples older than 30 s are ignored; a sample the round trip cannot explain triggers fast re-pinging, and three consistent ones are taken as a real step (previously the old lowest-RTT sample kept winning for up to 24 s).
- Seek-only mode after a rate-change stall is now retried (after 10 min, doubling), not latched for the whole session; it is never used on the Web Audio engine, whose schedule cannot stall.
- Every song start re-anchors cleanly (implausible learned drift, over 0.3 %, is dropped). An fppd restart (new epoch) forces one clean seek. The "next track" prefetch now works on every pass through the playlist (it was skipped after the first pass).
- Output latency is re-measured after any idle period (between songs / paused).
- Status page: per-phone "watchdog re-anchors N (reason@seconds into the session)", clock steps, latency steps, context jumps, drift resets; summary line at the top; the phone page shows "self-repairs N".
- New fault-injection test (`test/watchdog-test.js`). Details: docs/15-self-healing.md.

## 0.4.1
- Web Audio now keeps playing with the screen off on Android Chrome: a playing `<audio>` element (an inaudible looping keep-alive file, or optionally the context's MediaStream via `?route=stream`) makes Chrome treat the page as media playback; Media Session metadata + play/pause lock-screen controls.
- Interruptions handled: the player notices a suspended/interrupted AudioContext or a paused element, asks the browser to resume, then fixes the position with one seek (no long speed slew).
- Web Audio is the automatic default on Android Chrome; the standard `<audio>` player is used everywhere else and as a fallback if decoding fails. `?engine=element|webaudio|auto` overrides.
- Lower memory: only the current track is decoded; the next one is fetched as compressed bytes and decoded 25 s before the switch.
- Status page: output route, context state, interruptions/recoveries per phone.
- iPhone/iPad (documented behaviour, not tested on a real device): standard `<audio>` player, `navigator.audioSession.type = "playback"`, `preservesPitch = false`, rare and small rate changes (an iOS profile), and automatic fallback to seek-only holding if rate changes cause audible stalls. The status page flags iOS phones and their engine. Details and sources: docs/14-ios.md.
- Timing ("audio delay fix"): saved separately for each player (the old single value moves to the standard player) and restored on page load. The control is now collapsed behind "Adjust timing", has no drag slider (tap -50/-5/+5/+50), shows e.g. "+120 ms" or "0 ms · default", and has "Reset to 0".

## 0.4.0
- Fix audible drift on Android Chrome: the player now sets `preservesPitch = false`, so speed nudges are plain resampling (exact, linear). With pitch preservation on, Chrome ignored nudges within ~0.1 % and time-stretched larger ones non-linearly, so the sound wandered while the reported error looked fine. Details: docs/12-android-chrome-drift.md.
- Calmer controller: smaller rate limits (0.8 % normal, 3 % after a seek), at most 1 % change per decision, drift learning also inside the deadband.
- Optional Web Audio player (`/?engine=webaudio`, or the link under the sync graph): decodes the track and measures what is at the speaker with `getOutputTimestamp()` / `outputLatency`.
- status.json / status page: per-phone diagnostics (player path, clock path, preservesPitch, output latency, learned drift, last rates, browser).

## 0.3.0
- First add-on release: standalone server (relay from FPP plugin or plain MultiSync), HTTPS/wss via nginx with /ssl certs, HTTP fallback.
