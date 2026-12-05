# 11. Native calibration options (App Clip, Instant Apps, PWA)

> **0.6.29 context:** Historical native/browser alternatives. The current visitor path remains browser-only; capture-based Android calibration and manual trial are implemented. Real Safari/iPhone and wireless vehicle testing are pending. See [doc 20](20-chirp-calibration.md) and [doc 22](22-release-validation.md).

Researched 2 December 2026 (America/Chicago), about 15 minutes, from
current public Apple, Google, WebKit, Chrome, MDN and caniuse docs, plus
PulseMesh's public write-up (doc 10). No code, no accounts created.
Labels: **DOCUMENTED** (URL + short quote or paraphrase), **INFERRED**,
**NEEDS TESTING**.

Goal: plan the simplest way to get PulseMesh-like chirp-and-mic delay
measurement on iOS and Android in this project, whose player and audio
live on a private LAN / guest VLAN (docs 08–09).

## Recommendation (start here)

**Do not build an App Clip or a Play Instant / TWA app as the first
step.** The simplest path that can actually work for visitors is:

1. **Android: do the chirp measurement in the existing HTTPS web
   player**, in Chrome, with no install and no Play developer account.
   PulseMesh already does this in-page. Use
   `AudioContext.outputLatency` first (automatic, like PulseMesh's
   "device-reported delay"), then optional mic chirp, then the existing
   slider.
2. **iOS: do not rely on in-page mic calibration.** Use
   `AudioContext.outputLatency` where Safari exposes it (iOS 18.4+),
   plus the guided tap-to-match slider. Safari still changes the audio
   route when a page opens the mic, so a web-page chirp would often
   measure the wrong path (PulseMesh says so; a WebKit bug on iOS 27
   still shows route and quality problems).
3. **Add a native iOS App Clip only later**, and only if automatic
   reported latency plus the slider is not good enough in cars. That
   step requires Bill to join the Apple Developer Program ($99/year),
   ship a real parent app through App Review, and assumes visitors have
   internet so iOS can download the clip from Apple. The clip itself
   cannot talk to our LAN server.

Google Play enrollment ($25 one-time) is **not** required for this
path. Android Instant Apps are discontinued and are not an option.

## Why an App Clip is a poor first step for this project

An App Clip *can* play a chirp and record the mic with native
`AVAudioSession` control, which is exactly why PulseMesh uses one on
iPhone. Several hard constraints make it a bad fit as our starting
point:

| Constraint | Why it matters here |
|---|---|
| A parent App Store app is required | "the full app must include the same functionality as the App Clip" and you must "upload a build that includes an App Clip" before you can even configure experiences. [App Clip functionality](https://developer.apple.com/documentation/appclip/choosing-the-right-functionality-for-your-app-clip), [App Store Connect overview](https://developer.apple.com/help/app-store-connect/offer-app-clip-experiences/overview-of-app-clips/) |
| Apple Developer Program, **$99/year** | Required to distribute on the App Store. [Apple Developer Program](https://developer.apple.com/programs/) |
| App Review | The parent app and the clip go through review. Subsequent versions must keep the clip or it disappears. |
| Clip is downloaded from Apple, not from our Pi | "your device sends to Apple information about which App Clip to retrieve and download to your device." [Apple Support HT102093](https://support.apple.com/en-us/102093). **Offline guest Wi-Fi cannot fetch the clip.** |
| Associated domain / AASA | QR / Safari invocation URLs need an HTTPS domain with an AASA file, or an Apple-generated `appclip.apple.com` link. [Associating your App Clip with your website](https://developer.apple.com/documentation/appclip/associating-your-app-clip-with-your-website). If the only hostname is a public A record pointing at a **private** IP, Apple's servers cannot fetch the AASA file (**INFERRED** from how AASA and App Store Connect verification work). |
| **App Clips cannot use the local network** | "App Clips can’t perform local network operations." [TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy). Low-level / Bonjour APIs are unavailable; use `URLSession` or Network.framework, which still cannot do local-network operations in a clip. So the clip cannot call `https://192.168.x.y` or our guest-VLAN HA box directly. |
| Size | Typical QR / App Clip Code invocations: keep the uncompressed binary under 15 MB (25 MB on iOS 27.3+). 100 MB only for digital invocations under extra conditions, or Apple's demo link. [Choosing the right functionality](https://developer.apple.com/documentation/appclip/choosing-the-right-functionality-for-your-app-clip) |

PulseMesh can ignore the LAN restriction because their player and
backend live in the cloud. We cannot: our audio and WebSocket are
on the HA box.

A feasible *later* App Clip design, if we still want native iOS
measurement:

- Associated domain is a **publicly reachable** host (or use a default
  App Clip link on `appclip.apple.com`, [WWDC23](https://developer.apple.com/videos/play/wwdc2023/10178/)), not the LAN IP.
- The clip only measures. It never talks to the HA box.
- It returns the visitor to Safari with a URL such as
  `https://<name>.duckdns.org:8443/?calMs=212`. Safari, not the
  clip, loads the local player (**INFERRED** that this hand-off works;
  needs a device test). Local DNS still has to resolve that name
  (doc 08).
- Visitors need **internet** (guest Wi-Fi with internet, or cellular)
  just to download the clip. A guest network with no internet will not
  invoke it. That matches "keep internet on the guest network" in doc 08.

Web-player deep link: Safari can show a Smart App Banner / App Clip
card when the page's HTTPS URL is the associated domain
([Offering an App Clip from Safari](https://developer.apple.com/documentation/appclip/offering-an-app-clip-from-our-website)
— if that exact doc path 404s, the same mechanism is described in
[Apple Support HT102093](https://support.apple.com/en-us/102093) as
"launching an App Clip from a smart App Clip banner in Safari"). A
plain button that opens the `appclip.apple.com` or associated URL also
works and does not require the LAN hostname to be the associated
domain. **NEEDS TESTING** on a real iPhone from our local player page.

Microphone is allowed in App Clips: WWDC20 "Streamline your App Clip"
states App Clips "can request permission for camera, microphone, and
Bluetooth." Add `NSMicrophoneUsageDescription`. **DOCUMENTED.**

## iOS audio: can a native clip measure the current BT / CarPlay route?

**DOCUMENTED API.** `AVAudioSession.Category.playAndRecord` may route
output to Bluetooth A2DP if you pass
`.allowBluetoothA2DP` (iOS 10+). A2DP is output-only. If you also
pass `.allowBluetooth` (HFP), "the system gives hands-free ports a
higher priority for routing" when a device supports both.
[allowBluetoothA2DP](https://developer.apple.com/documentation/avfaudio/avaudiosession/categoryoptions-swift.struct/allowbluetootha2dp)

**Community / INFERRED, widely repeated:** use `.allowBluetoothA2DP`
and **not** `.allowBluetooth`, and the built-in mic stays as input
while A2DP output continues. That is the intended split for a chirp
loopback (phone mic hears the car or speaker).
[Stack Overflow, Rob Napier](https://stackoverflow.com/questions/65571861/how-to-use-internal-mic-for-input-and-bluetooth-for-output)

**CarPlay is weaker. Community, not an Apple guarantee:** several
developers report that `.playAndRecord` on **CarPlay** still drops
playback to an HFP-like / voice route even with `.allowBluetoothA2DP`,
while plain Bluetooth headphones behave as desired.
[Apple Developer Forums, May 2023](https://developer.apple.com/forums/thread/728414),
[Stack Overflow](https://stackoverflow.com/questions/76222065/while-recording-in-background-audio-playback-quality-loss-when-using-carplay).
A 2026 forum post also reports ~60 ms on wired CarPlay `.playback`
versus ~1100 ms on wireless CarPlay, and that duplex / voice-prompt
routes change quality and volume policy.
**NEEDS TESTING in Bill's car.** PulseMesh claims their *app* can
measure CarPlay on any iOS version and their App Clip can measure it
on iOS 27; they do not publish the session category they use.

**DOCUMENTED latency properties.** `AVAudioSession.outputLatency` and
`.inputLatency` (seconds). Re-read them after a route change.
[outputLatency](https://developer.apple.com/documentation/avfaudio/avaudiosession/outputlatency),
[inputLatency](https://developer.apple.com/documentation/avfaudio/avaudiosession/inputlatency).
These are the native counterpart to `AudioContext.outputLatency`.

## What Safari / WebKit can do today (no app)

`getUserMedia` requires a **secure context** (HTTPS or localhost).
[MDN getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia).
Our HA add-on HTTPS (doc 08) satisfies that.

`AudioContext.outputLatency`: **supported in Safari 18.4+ and Safari
on iOS 18.4+**; not in 18.3 and earlier.
[caniuse: AudioContext.outputLatency](https://caniuse.com/mdn-api_audiocontext_outputlatency).
Whether the number includes the full Bluetooth or CarPlay hop, or only
the OS buffer, **NEEDS TESTING** on real BT and CarPlay routes. Use it
as PulseMesh uses "the delay the device reports": a first automatic
correction, not the last word.

**In-page mic measurement on iOS is still a bad primary path.**
PulseMesh, documented: "When a web page turns the microphone on, iOS
changes how the audio is routed, so the page would be measuring a
different path from the one the music takes."
[PerfectSync comes to the web player](https://pulsemesh.io/blog/web-player-perfectsync).
WebKit bug [326286](https://bugs.webkit.org/show_bug.cgi?id=326286)
(iOS 27): with `echoCancellation: true`, playback crackles; with it
off, "output moves to the receiver (earpiece) at much lower volume."
That is current as of October 2026 reports, with a comment that a
workaround landed or was discussed for 27.2 — treat iOS 27 behavior as
**NEEDS TESTING**, not as a reason to put chirp calibration in Safari
first.

PulseMesh says CarPlay in Safari becomes measurable on **iOS 27** via
their App Clip, and that before iOS 27 the web player only offers a
slider. That is PulseMesh's documentation, not an Apple API promise
(doc 10).

## Android: Instant Apps, TWA, or a plain page?

**Google Play Instant is discontinued.** Official warning, last
updated mid-2026:

> "Google Play Instant will no longer be available. Starting December
> 2025, Instant Apps cannot be published through Google Play, and all
> Google Play services Instant APIs will no longer work. Users will no
> longer be served Instant Apps by Play using any mechanism."
> — [Overview of Google Play Instant](https://developer.android.com/topic/google-play-instant/overview)

There is no Android equivalent of an App Clip to adopt. Do not plan
around Instant Apps.

**A plain page in Chrome (our HTTPS player) can use the mic with no
install.** `getUserMedia` works in a secure context. That is the
PulseMesh Android web-player path, and it is the right default for us.

**TWA / Play wrapper:** a Trusted Web Activity can delegate mic
permission, but it requires a Play app, the **US$25 one-time** Play
Console fee
([Get started with Play Console](https://support.google.com/googleplay/android-developer/answer/6112435?hl=en)),
identity verification, and (for personal accounts) testing
requirements. It does not solve QR-on-the-yard-sign better than the
open web player, and it does not avoid the Bluetooth profile issue.
**Not recommended** unless we later want a store listing.

`AudioContext.outputLatency` is supported in Chrome 102+ and Chrome
for Android.
[caniuse](https://caniuse.com/mdn-api_audiocontext_outputlatency).
Same caveat: whether it fully reflects A2DP / Android Auto delay
**NEEDS TESTING**. PulseMesh still found devices that "report that
number wrong, sometimes by a quarter of a second or more" (doc 10),
which is why they added chirp measurement.

**Bluetooth SCO/HFP when the mic opens:** this is a platform/profile
limitation, not unique to Chrome. Opening a BT headset mic typically
moves the link from A2DP to HFP/SCO. PulseMesh documented the same
trap and said their Android web player "keeps the music on its normal
path while it listens." How they do that is not published.
**INFERRED** approach for us: request the **built-in mic** via
`enumerateDevices()` + `deviceId`, not the headset mic, and confirm
output stays on A2DP. **NEEDS TESTING** on Chrome Android with
car BT and Android Auto (PulseMesh also remeasures Android Auto every
drive). Some cars play a short call tone the first time the mic is
allowed (PulseMesh, doc 10).

QR distribution on a local network is straightforward on Android: the
existing player URL on HTTPS, same as today. No store, no associated
domain, works with or without internet once the phone is on the guest
Wi-Fi (doc 08).

## Comparison

| | iOS Safari (HTTPS page) | iOS App Clip + parent app | Android Chrome (HTTPS page) | Android Instant / TWA |
|---|---|---|---|---|
| Mic from the browser / clip | Yes, secure context; **route often changes** | Yes, native session; A2DP+phone mic likely; CarPlay uncertain | Yes, secure context, no install | Instant: **gone**. TWA: yes, after Play enrollment |
| Play chirp and measure the show path | Unreliable (PulseMesh + WebKit) | Feasible for BT speakers; CarPlay **NEEDS TESTING** | Feasible; must avoid SCO; **NEEDS TESTING** in cars | TWA same as Chrome, extra store burden |
| QR on an **offline** guest LAN | Player already works | **No** — clip is fetched from Apple | Player already works | Instant: no. TWA: install needs Play / internet |
| Talk to our LAN server | Yes (the page is already there) | **No** (TN3179) | Yes | TWA: yes, it's a wrapped page |
| Enrollment | None | **$99/year** + App Review | None | TWA: **$25 once** + verification |
| Ongoing burden | Web only | Xcode, yearly fee, review, AASA, two binaries | Web only | Play Console, signing, store listing |

## Suggested build order (still no code in this round)

1. **Automatic reported-latency compensation** in `sync-engine.js`,
   both platforms: read `audioContext.outputLatency` (and
   `baseLatency` where useful) after the output route settles, and
   apply it like PulseMesh's "delay the device reports." Keep the
   slider as override. No developer enrollment. **NEEDS TESTING** on
   BT, CarPlay and Android Auto.
2. **Android in-page PerfectSync-style chirp**, HTTPS only, built-in
   mic if we can select it, fallback to the slider. Field-test in a
   car before promising it.
3. **iOS:** guided tap-to-match (doc 09) remains the reliable
   in-browser path. Revisit an App Clip only if step 1 is clearly not
   enough for iPhone-in-car visitors and Bill is willing to enroll
   ($99/year) and ship a small parent app whose only visitor-facing
   job is calibration (the full app must include the clip's feature).
4. Do not plan on Google Play Instant. Do not require a TWA for
   calibration.

## Enrollment and cost (for Bill)

- **Not required for the recommended path:** no Apple or Google
  developer account.
- **Apple Developer Program: $99 per year**, only if we later ship an
  App Clip or App Store app.
  https://developer.apple.com/programs/
- **Google Play Console: US$25 one-time** registration fee, only if we
  later ship a Play app or TWA. Personal accounts also have identity
  and testing requirements.
  https://support.google.com/googleplay/android-developer/answer/6112435
- **TestFlight** can be used to try a future App Clip on Bill's
  iPhone before public QR invocation, but public yard-sign invocation
  still needs a reviewed App Store build and internet to Apple.

## Documented vs inferred (checklist)

**DOCUMENTED**

- App Clip requires a parent app with the same functionality; configure
  experiences only after uploading a clip-containing build; keep the
  clip in later versions.
- Apple Developer Program is $99/year; Play Console is $25 one-time.
- App Clip is retrieved from Apple; mic permission is allowed; size
  limits as above; associated domains / AASA (or default
  `appclip.apple.com` links).
- App Clips cannot perform local network operations (TN3179).
- `allowBluetoothA2DP` vs `allowBluetooth` priority; session
  `outputLatency` / `inputLatency`.
- `getUserMedia` needs a secure context.
- `AudioContext.outputLatency`: Safari 18.4+, Chrome 102+ / Chrome
  Android (caniuse).
- Google Play Instant ended December 2025.
- PulseMesh: iOS web mic changes the route; Android can measure
  in-page if they keep the music path; slider fallback; iOS App Clip
  for measurement.

**INFERRED or community, needs a device test**

- A public A record to a private IP will fail Apple's AASA crawl.
- Handing the measured offset back to the LAN player via a query
  string in Safari, after the clip itself never touches the LAN.
- Whether iOS uses cellular to download a clip when guest Wi-Fi has
  no internet.
- `.allowBluetoothA2DP` without `.allowBluetooth` keeps A2DP + phone
  mic on headphones, but CarPlay may still drop to a voice route.
- Whether `AudioContext.outputLatency` includes the full BT / CarPlay
  / Android Auto hop, or only the OS buffer.
- Whether Chrome Android can stay on A2DP if we force the built-in
  mic `deviceId`.
- iOS 27 Safari CarPlay measurability (PulseMesh claim) and the
  current state of WebKit bug 326286 after 27.2.
