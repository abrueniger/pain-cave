# PainCave – V1 spec

Desktop app for indoor training on a **Wahoo KICKR CORE 2** with the **Zwift Ride**
smart frame and its handlebar controllers, without a Zwift subscription.
The trainer runs in ERG mode; the Ride's shift paddles change the target watts.

## Platform

- Electron + TypeScript, Bluetooth via Web Bluetooth (Chromium).
- Developed on Windows, built and used on macOS (Apple Silicon). Unsigned build,
  opened once via right-click → Open (or `xattr -cr`).
- macOS needs `NSBluetoothAlwaysUsageDescription` in the app's Info.plist.
- UI language: English. Dark theme.
- iPad app from the same repo, see *iPad app*.

### iPad app

- iPadOS 26+, iPad only. Swift shell in `ios/`, no Capacitor, no Swift packages.
- iOS suspends web views in the background, so the ride must not live in one. The shared core
  (`src/core/`: engine, device protocol, database, coach) runs in **JavaScriptCore inside the app
  process**; the React UI runs in a WKWebView and only displays (`src/renderer/src/ios.ts` ↔
  `src/ios/core.ts`). If iOS drops the web view, the UI reloads and picks up the running ride.
- Native parts: CoreBluetooth, SQLite, audio. Background modes `bluetooth-central` and `audio`;
  the trainer's ~1 Hz data keeps waking the app. The engine counts by wall clock and catches up on
  seconds it slept through.
- Audio mixes with other apps and lowers them briefly while the coach speaks or a beep plays.
- Overlay (`ios/PainCave/Overlay.swift`): a **picture-in-picture** window with watts (large), heart rate
  and time. Opens by itself when the rider leaves the app during a ride, closes when
  they return or the ride ends; its X hides it until the next switch, the setting
  `overlay` = `0` turns it off. The numbers are drawn as video frames,
  because only video gets the system's X; its pause button does nothing. The simulator shows such
  frames black, so there it uses a view instead, without an X.
- iPadOS allows one picture-in-picture window at a time: a video in picture in picture replaces the overlay.
- App Review may object to picture in picture for something that is not a video. Internal TestFlight testers
  need no review.
- Windows below 600 pt wide (Slide Over) show the mini view: the same numbers as the overlay, no controls.
- Overlay and mini view are calm on purpose (`src/core/glance.ts`), the ride screen keeps the live values:
  - Watts show the **target** while 3-s power is within ±5 % (at least ±10 W) of it. After 5 s outside, the real
    power appears in yellow with ↓ or ↑, updated every 2 s, until 2 s back on target.
  - Heart rate updates every 5 s; the zone is a coloured stripe.
  - Time in minutes; below one minute left in steps of 10 s, the last 10 s one by one.
- No Bluetooth state restoration: if iOS kills the app, the ride ends there and is
  recovered from the stored samples on the next start.

## Devices (Bluetooth only)

| Device | Protocol | Required |
|---|---|---|
| KICKR CORE 2 | FTMS (Fitness Machine Service), ERG via *Set Target Power* | yes – Start is disabled without it |
| Zwift Ride controllers | Zwift custom BLE service ("RideOn" handshake, protobuf button events) | no – keyboard fallback |
| Heart rate strap | Standard BLE Heart Rate Service | no – HR tile stays empty |

- **Settings screen** (devices, HR zones, FTP) with three device slots (Trainer, Controller, HR). "Scan" lists devices
  filtered by service; the chosen device's name/id is stored in `settings`.
- On app start, stored devices reconnect automatically (Electron's device chooser
  is intercepted and the stored device is picked without a dialog).
- Status bar shows one dot per device: green connected, yellow searching, grey not found.
- Connection lost during a ride → auto-reconnect, ride continues. On trainer
  reconnect the current target is re-sent. No power data counts as cadence 0 (auto-pause).
- Hint on the devices screen: close the Wahoo app / Zwift / Zwift Companion, the
  trainer and controllers usually accept only one controlling app.

## Hardware findings (spike, 2026-09-26, Windows + bleak)

Verified on the real KICKR CORE 2 and Zwift Ride. Spike code: [`spike/`](../spike).

**KICKR CORE 2** – advertises as `KICKR CORE xxxx`, services FTMS `0x1826` + Cycling Power `0x1818`.
- Control point `0x2AD9`: write `00` (request control), `07` (start), `05 <int16 LE watts>`
  (set target power). Each is acknowledged by an indication `80 <opcode> 01`.
- Indoor Bike Data `0x2AD2`, ~1 Hz, flags `0x0044`: speed (0.01 km/h), cadence (0.5 rpm),
  power (int16 W). ERG follows a new target within ~2–3 s.

**Zwift Ride** – two BLE peripherals named `Zwift Ride`, manufacturer data company `0x094A`,
first byte `0x08` = **left**, `0x07` = right. Advertised service `0xFC82`.
- **Connect to the left one only** – it relays the right controller's buttons.
- Characteristics: `00000002-19ca-4651-86e5-fa29dcdd09d1` notify (events),
  `…0003…` write-without-response (commands), `…0004…` indicate (responses).
- Handshake: subscribe to `…0002` and `…0004`, write ASCII `RideOn` to `…0003`;
  reply `RideOn` on `…0004`. No encryption, no pairing.
- Event `0x23` + protobuf: field 1 = button bitmap varint, **active-low**, full
  state snapshot resent repeatedly → detect edges. Field 3 (repeated) = analog
  `{1: channel, 2: zigzag sint32}`, channel 0/1 = left/right brake paddle, −100…100.
- Other events: `0x19` battery (byte 2 = percent), `0x15` keep-alive (ignore),
  `0x2A` log data after handshake (ignore).

| Bit | Button | Bit | Button |
|---|---|---|---|
| `0x0001` | d-pad left | `0x0100` | left shift up |
| `0x0002` | d-pad up | `0x0200` | left shift down |
| `0x0004` | d-pad right | `0x0400` | left power-up |
| `0x0008` | d-pad down | `0x0800` | left on/off (per BikeControl, not measured) |
| `0x0010` | A | `0x1000` | right shift up |
| `0x0020` | B | `0x2000` | right shift down |
| `0x0040` | Y | `0x4000` | right power-up |
| `0x0080` | Z | `0x8000` | right on/off (per BikeControl, not measured) |

**Gotchas**
- Ride firmware newer than 1.2.0 reportedly hides the custom service until the Zwift
  app unlocks it (BikeControl). Don't update the controller firmware. If the service is
  missing, tell the user that firmware is the likely cause.
- A killed process can leave a stale connection/GATT cache on Windows: the device
  isn't found or characteristics are missing. Reconnect with retry.
- Devices go to sleep quickly when idle; press a button / pedal before scanning.
- HR strap not yet tested on hardware (standard profile, low risk).

## Controls

| Input | Action |
|---|---|
| Left shift up / down | target ±50 W |
| Right shift up / down | target ±10 W |
| Keyboard ↑ / ↓ | ±10 W |
| Keyboard Shift+↑ / Shift+↓ | ±50 W |

- Target clamped to **50–1000 W** (in planned mode: plan + offset is clamped).
- All other Ride buttons are unassigned in V1. Step sizes are constants, no settings UI.
- Target changes from shifting are sent to the trainer immediately.

## Modes

### Free ride
Starts at **100 W** ERG. Shifting changes the target. Runs until you press End.

### Planned workout
A workout is an ordered list of blocks:

- **Steady** – duration, watts.
- **Ramp** – duration, start watts, end watts (up or down). The target rises/falls
  **linearly**, sent to the trainer at most once per second.

Shifting adds an **offset** that applies from now until the end of the workout
(including later blocks and ramps). UI shows it as "plan 170 + 20".
The workout ends automatically after the last block.

### Ramp test
Own mode (`mode = 'ramp'`), started from Home or the top of Workouts; logic in
`src/core/engine/rampTest.ts`, coach in `src/core/engine/coach.ts`.

- Before the start the rider enters their FTP (default: the stored one) — it only sets how hard
  the coach pushes; it is not saved.
- Warm-up 5 min at 80 W ("Start ramp now" after 2 min), then **100 W + 20 W every minute**,
  open-ended. Shifting works in warm-up and cool-down, not during the ramp.
- **Failure** (armed after the first step, frozen while trainer data is stale): cadence 0 for 3 s,
  or below 50 rpm for 5 s (the counter only resets at ≥ 60 rpm), or 3 s power below 85 % of the
  target for 5 s (not in the first 10 s of a step or after a resume). From 2 s on a
  "Keep pedalling" banner counts down. "I'm done" (or Space) ends it at once.
- **Result:** FTP = 75 % of the best 60 s average during the ramp; none if fewer than 3 steps
  were completed. Then 5 min cool-down at 50 W; the ride ends by itself. The result card offers
  "Set FTP"; the ride stores the blocks actually ridden and the result (`result_json`).
- **Voice coach** (setting `voiceCoach`, default on): explains the protocol and the one rule
  (no standing) during the warm-up,
  counts down, announces each step, pushes at 30 s left (tiers by step / rider FTP: < 75 % only
  every second step, < 95 %, ≤ 110 %, above) and again at 15 s left from 95 %, calls out passing
  the FTP / the last test / the best test, warns on failure, then congratulates and leads the
  cool-down. Clips: `public/voice/<id>.ogg`, texts and generator in `tools/voice/`.

## Ride lifecycle

- **Start** (button): recording begins, first target is sent.
- **Pause**: manual (button) or **auto** when cadence is 0 for > 3 s.
  While paused: clock stops, no samples written, plan position frozen,
  trainer resistance set to minimum.
- **Resume**: pedaling again, or button.
- **End**: button, or automatically after the last block. Then the summary screen
  with **Save** / **Discard**.
- Samples are written to the DB continuously (1 Hz), so a crash doesn't lose the ride.
  Discard deletes the ride.

## Ride screen

- Status bar: device dots, current block and next block (planned), Pause, End.
- Large tiles: **Power** (3 s average), **Target** (with "plan X + offset").
- Medium tiles: **Heart rate** (tile coloured by zone), **Cadence**,
  **Time** (planned: block time left + total time left; free: elapsed).
- Full-width chart:
  - planned: whole workout profile in the background, ridden part darker,
    offset shown as dashed line from now on, vertical line at the current position;
  - free: x-axis grows with the ride, target drawn as a step line;
  - both: actual power line, heart rate line on a second axis.
- Footer: avg power, avg HR, kJ, elapsed.
- Recorded but not shown: speed.

### Heart rate zones
% of max HR, max HR stored in `settings` (default **175**):

| Zone | % max HR | Colour |
|---|---|---|
| Z1 | 50–60 | grey |
| Z2 | 60–70 | blue |
| Z3 | 70–80 | green |
| Z4 | 80–90 | yellow |
| Z5 | 90–100 | red |

## Workout builder

- Name + total duration, static profile preview (same chart as the ride),
  updates on every change.
- Block list: type (Steady | Ramp), duration (m:ss), watts or start → end; per row
  duplicate and delete. **Drag & drop** by the handle to reorder; Alt (⌥) or Ctrl
  while dropping copies the block; Alt+↑/↓ moves the focused block.
- "+ Steady" (default 5 min @ 150 W) and "+ Ramp" (default 5 min from the previous
  block's watts to +50 W).
- Explicit Save; warning when leaving with unsaved changes.
- Workout list: new, edit, duplicate, delete, start.

## Home

Free ride card, the 3 most recently edited workouts, the last ride (mini chart +
4 stats) and device status. Look and feel: [design.md](design.md) – dark theme,
violet accent, Archivo.

## Ride history

- List: date, mode, workout name, duration, avg power, avg HR, kJ.
- Detail: static ride chart + summary (same screen as the post-ride summary). Delete, export as FIT.

### FIT export

- `src/core/fit.ts` turns a ride into a FIT activity file: one record per sample (power, heart rate, cadence, speed,
  distance added up from speed), one lap, one session with sport cycling / sub-sport indoor cycling. No position data.
- Pauses are left out, because samples only know moving time: elapsed time = moving time.
- The same ride always gives the same bytes, so a second upload is the same activity for Strava's duplicate check.
- Works for crashed rides too; disabled for rides without samples. Nothing is stored about exports.
- Desktop: save dialog (default: Downloads). iPad: the core hands the file to the native share sheet.
  Afterwards the page links to Strava's upload page.
- **No Strava API** (decided 2026-12-27): since June 2026 creating an API app requires a paid Strava subscription, and the
  token exchange always needs a client secret, which can't ship in a public repo or a build. Uploading files needs neither.

## Data (SQLite via built-in `node:sqlite`, no native module)

Stored in the Electron `userData` directory; on the iPad in the app's Application Support directory
(system SQLite, same schema and migrations).

```
workouts   id, name, power_unit ('watts'|'ftp'), category, blocks_json, created_at, updated_at
rides      id, started_at, ended_at, mode, workout_id, workout_name, ftp,
           blocks_json (resolved snapshot: absolute watts, intervals expanded; ramp test: as ridden),
           result_json (ramp test: ftp, best1minW, steps, peakW, riderFtp),
           duration_s, avg_power, max_power, avg_hr, max_hr, avg_cadence, kj
samples    ride_id, t_s, power, target_power, cadence, hr, speed
ride_bests ride_id, duration_s (5|60|300|1200), watts
settings   key, value   (maxHr, ftp, ftpRecords, voiceCoach, overlay, device.*)
```

Migrations via `PRAGMA user_version` (v1 example workout, v2 units/categories/bests +
15-workout library in % FTP, v3 plan facts, v4 ramp test results — removes the old
fixed-step 'Ramp test' library workout unless it was edited). Blocks: steady, ramp, intervals (repeat × on/off); power in
the workout's unit. A ride resolves the plan to absolute watts with the FTP at start.
`.zwo` import maps SteadyState/Warmup/Cooldown/Ramp/IntervalsT (FreeRide → 55 %,
MaxEffort → 150 %). Progress screen: weekly volume, time in HR zones, best efforts,
FTP estimate (95 % of the best 20 min, last 90 days), fitness per repeated workout
(avg power / avg HR).

Samples store raw values, the 3 s average is display-only.

## Development

- **Fake devices** mode: simulated trainer (power noisy around target, cadence ~90),
  simulated HR (slowly rising with load), shifting via keyboard, F8 stops pedaling,
  F9 grinds at ~45 rpm (a failing ramp test). Enables UI work without hardware.
  `?tick=100` in the URL fast-forwards rides 10× (fake mode only).

## Build order

1. ~~Hardware spike~~ – done (Python/bleak), see *Hardware findings*.
2. Fake devices + free ride incl. recording and DB.
3. Planned workouts + builder.
4. Ride history.
5. macOS build.

## Out of scope for V1

Wi-Fi / Wahoo Direct Connect (DIRCON), TSS/CTL training load, automatic Strava sync (see *FIT export*),
intervals.icu sync,
code signing, auto-update, settings UI beyond max HR.
