<p align="center">
  <img src="build/icon.png" width="96" alt="PainCave icon">
</p>

<h1 align="center">PainCave</h1>

<p align="center">
  <b>Structured ERG training for the Zwift Ride and the Wahoo KICKR CORE 2 — no subscription.</b><br>
  Your shifters become watt controls, your workouts live on your laptop, your data stays yours.
</p>

<p align="center">
  <a href="https://github.com/abrueniger/pain-cave/releases/latest"><b>Download for macOS / Windows</b></a> ·
  <a href="#features">Features</a> ·
  <a href="#development">Development</a>
</p>

![Riding a planned interval workout](docs/screenshots/ride.png)

## Why

The Zwift Ride is a great smart frame — but without a Zwift subscription its virtual shifting and
handlebar controllers go quiet. PainCave talks to the hardware directly over Bluetooth and turns it
into a focused training tool: the KICKR holds your target power in **ERG mode**, and the Ride's
shift paddles change that target instead of virtual gears — **left ±50 W, right ±10 W**.

No account, no cloud, no game world. A big, glanceable screen in front of you, a workout that tells
you what's coming next, and a history that shows whether you're getting fitter.

## Features

**Ride**
- **Free ride** — starts at 100 W, shift up and down as you go.
- **Planned workouts** — the whole profile ahead of you, a "now" marker, the current and next block,
  and a 5-second countdown with beeps before every block change. Shifting adds an offset to the
  rest of the workout when you feel strong (or don't).
- **Ramp test** — 5 min warm-up, then 100 W and +20 W every minute until you can't go on. It notices
  when you're done (cadence below 50 rpm for 5 s, not a 1-second dip), estimates your FTP (75 % of
  your best minute) and sets it with one click. A **voice coach** explains the test, announces every
  step, pushes harder the closer you get to your FTP and congratulates you at the end.
- **Big, condensed numbers** readable from the saddle: 3-s power, target, heart rate tile coloured
  by zone, cadence, speed, distance, block time left.
- **Auto-pause** when you stop pedaling, **keeps the display awake**, reconnects dropped devices,
  and never loses a ride — samples are written every few seconds.

**iPad**
- The same app for iPadOS 26: same workouts, ramp test, coach, history and achievements.
- **Watch a video while you ride** — the ride keeps recording and holding your watts in the background,
  and beeps and the coach play over the video's sound.
- Switch to another app during a ride and a **small floating window** opens by itself: watts, heart rate with
  its zone, and time. It stays calm while you hold the target and turns yellow when you don't. Drag it to any corner, pinch it smaller, tap it and then the X to hide
  it until the next switch, or turn it off in Settings. The ride goes on either way.
- iPadOS shows only one such window at a time, so watch the video in its own app, not in picture in picture.
- Or put PainCave itself in a **Slide Over** window: it shrinks to the same numbers.

**Strava & co.**
- Every ride has an **Export FIT** button (iPad: **Share FIT**), right after the ride and later in the history: a FIT
  file with power, heart rate, cadence, speed and distance, marked as indoor cycling.
- Upload it at [strava.com/upload/select](https://www.strava.com/upload/select). On the iPad pick Strava in the
  share sheet if it is offered there, otherwise save the file to Files and upload it on the website.
- There is no automatic sync: Strava's API requires a paid Strava subscription, a file doesn't.

**Workouts**
- **Builder** with steady, ramp and **interval** blocks, drag & drop (hold ⌥/Alt to copy),
  live profile preview, in **watts or % FTP**.
- **14 classic workouts** included — sweet spot, over-unders, threshold, VO2max 30/30s, Tabata,
  pyramid and more.
- **Import `.zwo` files** from Zwift, intervals.icu, TrainerDay or anywhere else.

**Progress**
- Weekly volume, time in heart-rate zones, best efforts (5 s · 1 · 5 · 20 min).
- **FTP estimate** from your best 20 minutes — one click to apply it to all % FTP workouts.
- **Fitness per workout**: ERG keeps the power fixed, so your heart rate is the signal. Ride the same
  workout again and see "−6 bpm at the same power since August".

**Achievements**
- **Levels** — 1 kJ of work = 1 XP, from *Rookie* to *Legend*.
- **Milestones** for distance, time, rides and *pain* (minutes in zones 4–5), records for new bests,
  and specials like *As planned* or *Harder than planned*. Everything is derived from your rides.

| | |
|---|---|
| ![Home](docs/screenshots/home.png) | ![Workout builder](docs/screenshots/builder.png) |
| ![Progress](docs/screenshots/progress.png) | ![Achievements](docs/screenshots/achievements.png) |
| ![Ride summary with level-up](docs/screenshots/summary.png) | ![Level and titles](docs/screenshots/achievements-2.png) |

## Hardware

| Device | Status |
|---|---|
| Wahoo KICKR CORE 2 | target device — FTMS over Bluetooth, ERG verified on hardware |
| Zwift Ride handlebar controllers | target device — protocol verified on hardware |
| Other FTMS smart trainers | should work, untested |
| Bluetooth heart rate straps | standard Heart Rate Service |

- Close the Wahoo app, Zwift and Zwift Companion before riding — the trainer and the controllers
  accept only one app at a time.
- Zwift Ride controller firmware newer than 1.2.0 reportedly hides the controller service — avoid
  updating it via Zwift Companion.
- Pair your devices once under **Settings**; they reconnect automatically on the next start.

**Keyboard fallback during a ride:** ↑/↓ ±10 W · Shift+↑/↓ ±50 W · Space pause/resume.

## Install

Grab the latest build from [**Releases**](https://github.com/abrueniger/pain-cave/releases/latest):
the `.dmg` for macOS (Apple Silicon) or the `.zip` for Windows.

The builds are not code-signed:
- **macOS** — right-click the app → *Open* the first time, or run `xattr -cr /Applications/PainCave.app`.
- **Windows** — SmartScreen: *More info* → *Run anyway*.

**Your data** lives outside the app, so updating is safe:
`~/Library/Application Support/PainCave/paincave.db` (macOS) or `%APPDATA%\PainCave\paincave.db`
(Windows). Schema changes run as versioned migrations on start, and PainCave keeps a backup copy
of the database next to it before each one.

## Development

Requires Node 24+.

```bash
npm install
npm run dev:fake   # simulated trainer, controller and HR strap (F8 toggles pedaling, F9 grinding)
npm run dev        # real Bluetooth devices
npm test           # vitest
npm run typecheck
npm run build:mac  # on a Mac → dist/PainCave-<version>-arm64.dmg
npm run build:win  # → dist/win-unpacked/PainCave.exe
npm run ios        # on a Mac → builds the web parts and opens the Xcode project
```

- **Stack:** Electron + React + TypeScript, Web Bluetooth, uPlot, SQLite via the built-in
  `node:sqlite` (no native modules).
- **One codebase:** `src/core/` holds everything both apps share — ride engine, Bluetooth protocol,
  database, coach. Electron runs it in the renderer and main process; on the iPad it runs in
  JavaScriptCore inside the native shell (`ios/`, glue in `src/ios/`), because iOS suspends web views in
  the background. The React UI is the same; on the iPad it only displays.
- **CI:** every push runs typecheck + tests and builds the macOS app and the iPad app (simulator)
  ([Actions](https://github.com/abrueniger/pain-cave/actions/workflows/ci.yml)).
- **Releasing:** bump `version` in `package.json`, then push a matching tag —
  `git tag v0.2.0 && git push origin v0.2.0` — and the
  [release workflow](.github/workflows/release.yml) publishes the macOS dmg and the Windows zip.
- **iPad build:** needs Xcode 26. Put your team in `ios/Signing.xcconfig` (git-ignored):
  `DEVELOPMENT_TEAM = XXXXXXXXXX`, and with a team other than the author's also your own bundle ID:
  `PRODUCT_BUNDLE_IDENTIFIER = com.example.paincave`. The simulator has no Bluetooth: add the launch argument `-fake`
  for simulated devices (and `-tick 100` for 10× speed). After changing TypeScript run
  `npm run build:ios` again. For TestFlight: *Product → Archive* in Xcode, then *Distribute App*
  (requires the Apple Developer Program). The version comes from `package.json`.
- **Docs:** [spec and verified hardware protocol](docs/spec.md) ·
  [design system](docs/design.md) · [gamification](docs/design-gamification.md).
  The `spike/` folder holds the Python/bleak scripts used to reverse-check the protocols.
- **Coach voice:** the clips in `src/renderer/public/voice/` are generated once, locally, from
  `tools/voice/lines.json` with [Fish Audio S2 Pro](https://huggingface.co/fishaudio/s2-pro)
  (`uv run tools/voice/generate.py`, Apple Silicon). Built with Fish Audio — the model is under the
  Fish Audio Research License (non-commercial); see [tools/voice/NOTICE](tools/voice/NOTICE).

## Disclaimer

PainCave is an independent project. It is not affiliated with, endorsed by or sponsored by
Zwift, Inc., Wahoo Fitness or Strava, Inc. "Zwift", "Zwift Ride", "Wahoo", "KICKR" and "Strava" are trademarks of their
respective owners and are used only to describe compatibility.
