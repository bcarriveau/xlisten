# 10. PulseMesh car / Bluetooth / CarPlay latency — public research

> **0.6.29 context:** Historical comparative research, not a claim of current PulseMesh features or pricing. xListen now uses browser-only local or optional cellular playback; wired phone-to-PC cellular calibration confirmed by ear. See [doc 20](20-chirp-calibration.md) and [doc 21](21-cellular-access.md).

Researched 2 December 2026 (America/Chicago), about 10 minutes, from public
PulseMesh pages and a quick pass over community posts. No login, no app
reverse-engineering. Labels:

- **DOCUMENTED** — official PulseMesh page, with URL and a short quote
- **SPECULATION / community claim** — third-party, not confirmed by PulseMesh
- **NOT FOUND** — looked, nothing public

## Short answer

PulseMesh does use mic-based auto-sync, but it is a **loopback chirp through
the car or Bluetooth speaker**, not a listen-to-FM match against the show
audio. Everyday car delay is first corrected automatically from the
**delay the device reports to the phone**. PerfectSync (Pro and up) measures
the real delay when that number is wrong, and saves it per car or speaker.
A **manual slider** is the fallback when a measurement can't be made, and
for CarPlay in the web player on iPhones not yet on iOS 27. They publish
test-rig numbers after calibration, and one "about 420 ms behind" example
for a Bluetooth speaker that reported its delay wrong. They do **not**
publish a general "typical Bluetooth is X ms / typical CarPlay is Y ms"
table.

## (1) Mic-based auto-sync (chirp / ultrasonic / listening to FM)

**DOCUMENTED: yes, mic-based, using a short chirp (or "a few short sounds")
played through the car or speaker and picked up by the phone mic.
Named PerfectSync. Opt-in with a tap; not used to lock to FM.**

From the app docs:

> "the app offers PerfectSync: it plays a short chirp through the speaker,
> listens with the phone's microphone, and calibrates to the delay it
> measures. The calibration is saved per device."
> — https://pulsemesh.io/docs/topics/app

From the car guide:

> "Perfect Sync measures the real delay: the phone plays a few short sounds
> through the car speakers, listens with its microphone, and calibrates to
> what it hears. The calibration is saved for that car, so next time it's
> one tap."
> — https://pulsemesh.io/guides/christmas-light-show-music-in-cars

From the 13 November 2026 web-player post:

> "Nothing happens until it's tapped. There's no microphone prompt and no
> pop-up." / "the show goes quiet for several seconds while the phone plays
> a few short sounds through the car or speaker and listens to them with
> its microphone."
> — https://pulsemesh.io/blog/web-player-perfectsync

Also confirmed on https://pulsemesh.io/docs/topics/web_player ("measures the
real delay with a short chirp") and an earlier post,
https://pulsemesh.io/blog/web-player-holds-sync (PerfectSync first described
as app-only; later updated that the web player can do it too).

**NOT FOUND: listening to the show's FM / outdoor speakers to align the
phone to that reference. NOT FOUND: ultrasonic beacons.** Public pages
describe only a loopback of the phone's own test sounds through the
viewer's output path.

## (2) How Bluetooth and CarPlay paths are handled

**DOCUMENTED: first hop is automatic compensation from the delay the
device reports. The leftover error is treated as a last-hop problem
(phone → car speakers), not as FM-radio delay.**

> "Most cars and Bluetooth speakers tell the phone how much delay they add.
> Both the web player and the app read that number and shift playback so
> that what comes out of the car speakers lands on the beat… The viewer
> does nothing — no calibration screen, no settings."
> — https://pulsemesh.io/guides/christmas-light-show-music-in-cars

> "PulseMesh playback itself is locked to your show clock within ±10ms.
> The car's delay happens after that, on the last hop from phone to
> speakers — so it needs its own correction."
> — same guide

CarPlay and Android Auto are explicitly in scope:

> "Yes — the phone compensates for the delay those systems report, and
> Perfect Sync covers the ones that report it wrong. In the web player,
> Android Auto and CarPlay on iOS 27 are measured; CarPlay on iPhones not
> yet on iOS 27 is measured in the app, or adjusted by ear in the browser."
> — https://pulsemesh.io/guides/christmas-light-show-music-in-cars

**DOCUMENTED platform limits (same problems we flagged in doc 09):**

- **Android web player** measures in the page, and they call out the
  call-audio trap: "Cars and speakers with their own microphone can switch
  into call audio the moment a page starts listening, and a measurement of
  call audio is a measurement of the wrong thing. The player keeps the
  music on its normal path while it listens." Some cars play a short call
  tone the first time the mic is allowed.
  https://pulsemesh.io/blog/web-player-perfectsync
- **Android Auto** is remeasured each drive, because "Android Auto's delay
  can change from one drive to the next." A quick sync of a few seconds is
  offered first, with last time's value as the second choice. They also
  note that turning the mic on "can nudge Android Auto's delay, and the
  nudge lasts until the audio restarts."
  https://pulsemesh.io/blog/web-player-perfectsync
- **iPhone web player** does **not** measure from Safari: "When a web page
  turns the microphone on, iOS changes how the audio is routed, so the page
  would be measuring a different path from the one the music takes."
  Measurement is done by a **PerfectSync App Clip** (no install), then back
  to Safari.
  https://pulsemesh.io/blog/web-player-perfectsync
- **CarPlay before iOS 27**, in Safari: "Safari plays web audio over
  CarPlay in a way whose delay can't be measured, so the player offers the
  slider." The native app "measures CarPlay on any iOS version."
  https://pulsemesh.io/blog/web-player-perfectsync
  and https://pulsemesh.io/guides/christmas-light-show-music-in-cars
- **Aux cable:** "an aux cable adds far less delay than Bluetooth to begin
  with." No number given.
  https://pulsemesh.io/guides/christmas-light-show-music-in-cars

Related, not car BT/CarPlay: the iOS app docs say AirPlay has a
**"2 second delay imposed by the AirPlay protocol"** that PulseMesh
adjusts for (audio may "run faster than normal for the first few seconds").
https://pulsemesh.io/docs/topics/app

## (3) Presets vs manual calibration / offset sliders

**DOCUMENTED: not a fixed show-wide offset and not a published table of
car-model presets.** The default is automatic, per phone, from the
device-reported delay. PerfectSync is an on-demand measurement, saved per
car or speaker, reused with one tap next time. A **slider to line the
music up by ear** is the fallback.

> "Because every car's delay is different, this is a per-phone correction,
> not a fixed offset you set on your display."
> — https://pulsemesh.io/guides/christmas-light-show-music-in-cars

> "Do viewers have to calibrate anything? Usually not. The correction is
> automatic… Perfect Sync calibration… is only for cars that report their
> delay wrong."
> — same guide

> "If a measurement can't be made, or comes out unclear, the player offers
> a slider instead, so the viewer can line the music up by ear."
> — https://pulsemesh.io/blog/web-player-perfectsync

The web-player "Sync it" button is off until the display owner turns on
**Web player PerfectSync** (beta, Pro and up, PulseMesh v2). Viewers on
the phone's own speaker can ignore it.

**NOT FOUND: a public list of per-car or per-Bluetooth-codec preset
values** (for example "CarPlay wireless = 220 ms late", which in this
project's convention is a slider value of +220 ms: positive plays audio earlier). Saved PerfectSync
results are per device, but the values themselves are not published.

## (4) Stated latency numbers for Bluetooth or CarPlay

**DOCUMENTED show-clock accuracy (this is the phone, before the car
hop):** playback "locked to your show clock within ±10ms"
(https://pulsemesh.io/guides/christmas-light-show-music-in-cars,
https://pulsemesh.io/docs/topics/web_player,
https://pulsemesh.io/docs/topics/app). Separate web-player test: phones
in the background "stayed within 5 ms of each other"; one run had a
Galaxy S24 and an iPhone 14 "never more than 2.4 ms apart."

**DOCUMENTED car/Bluetooth test numbers** from
https://pulsemesh.io/blog/web-player-perfectsync (their timecode rig):

| Situation | Stated result |
|---|---|
| Bluetooth speaker that **reports its delay wrong**, before PerfectSync | "about **420 milliseconds** behind the show" |
| Same, after PerfectSync (Galaxy S24, A52, Pixel 7 Pro, Pixel 6a) | "**31 milliseconds behind and 14 ahead**… three of the four within 18" |
| Android Auto (BMW i4 wireless, Mazda CX-9 wired, plus a test adapter) | calibrations "centred on the show, within about **30 milliseconds** either way" |
| Wireless CarPlay in a BMW i4, iPhone on iOS 27, via the App Clip | "within **12 milliseconds** of the show" |
| Devices that report delay wrong, in general | "sometimes by a **quarter of a second or more**" |

**DOCUMENTED AirPlay (not BT/CarPlay):** "the 2 second delay imposed by
the AirPlay protocol." https://pulsemesh.io/docs/topics/app

**NOT FOUND: a general typical-latency table** such as "Bluetooth A2DP is
150–350 ms" or "wired CarPlay is 30–100 ms." PulseMesh talks about
variation from car to car and about wrong reports, but does not publish
those typical ranges. The 420 ms figure is one mis-reporting Bluetooth
speaker, not a typical-car average.

## Community posts

A quick look at r/xLights PulseMesh threads
(https://www.reddit.com/r/xlights/comments/1guur9l/show_audio_on_your_phone_pulsemesh/
and https://www.reddit.com/r/xlights/comments/1p8fk2w/pulsemesh_and_fpp/)
found install and "it works" comments, not Bluetooth, CarPlay, or
mic-calibration detail. **NOT FOUND** there for questions (1)–(4).

## What this means for fpp-phone-sync (doc 09)

PulseMesh's public design matches several of our planned blockers and
workarounds:

- They also treat car delay as a last hop after the phone is already
  synced, and they also ran into iOS play-and-record rerouting and
  Bluetooth/Android Auto flipping to call audio.
- Their first line of defence is **device-reported output latency**
  (the same idea as `AudioContext.outputLatency` / platform-reported
  delay), not a guess-by-model preset table.
- Mic calibration is a **loopback chirp of the phone's own output**,
  not a correlation against FM. That avoids depending on an FM radio
  being on, and it measures exactly the path the listener hears.
- On iPhone they concluded a **web page cannot measure** the music
  path, so they use a native App Clip / app. Safari CarPlay before
  iOS 27 is slider-only.
- On Android they claim they can keep music on the normal
  (non-call) path while the mic is open. That is worth testing; it is
  the main gap between their web player and a page-only approach.
- Manual slider remains the fallback, as in our plan.

This does not replace a measurement in Bill's car. It does confirm that
a commercial product in the same niche chose automatic reported-delay
compensation, plus optional chirp loopback, plus a slider, and published
the iOS-web and call-mode limits we expected.
