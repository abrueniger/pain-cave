// A ride as a FIT activity file (Garmin FIT protocol), e.g. to upload to Strava. Pure bytes, runs in JavaScriptCore.
import type { RideSummary, Sample } from '../shared/types'

const FIT_EPOCH_S = 631065600 // 1989-12-31T00:00:00Z
const CYCLING = 2
const INDOOR_CYCLING = 6

// Base types: [code, size, value for "no data"]
const ENUM = [0x00, 1, 0xff] as const
const U8 = [0x02, 1, 0xff] as const
const U16 = [0x84, 2, 0xffff] as const
const U32 = [0x86, 4, 0xffffffff] as const
type Field = readonly [num: number, type: typeof ENUM | typeof U8 | typeof U16 | typeof U32, value: number | null]

const CRC = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400
]
export function fitCrc(bytes: ArrayLike<number>): number {
  let crc = 0
  for (let i = 0; i < bytes.length; i++) {
    for (const nibble of [bytes[i] & 15, bytes[i] >> 4]) crc = (crc >> 4) ^ CRC[crc & 15] ^ CRC[nibble]
  }
  return crc
}

const le = (value: number, size: number) => Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** i) % 256)

/** Collects messages. The layout of a message is written once, before its first use. */
function createWriter() {
  const data: number[] = []
  const defined: number[] = [] // global message number per local message type
  return {
    data,
    message(num: number, fields: Field[]) {
      let local = defined.indexOf(num)
      if (local < 0) {
        local = defined.push(num) - 1
        data.push(0x40 | local, 0, 0, ...le(num, 2), fields.length)
        for (const [field, [code, size]] of fields) data.push(field, size, code)
      }
      data.push(local)
      for (const [, [, size, none], value] of fields) {
        data.push(...le(value == null ? none : Math.min(none - 1, Math.max(0, Math.round(value))), size))
      }
    }
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "PainCave 2026-09-26 0930 Sweet spot.fit", local time */
function fileName(ride: RideSummary): string {
  const d = new Date(ride.startedAt)
  const title = ride.mode === 'free' ? 'Free ride' : ride.workoutName ?? 'Planned workout'
  const safe = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return `PainCave ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())} ${safe}`.trim() + '.fit'
}

/**
 * The same ride always gives the same bytes, so Strava can recognise a second upload.
 * Samples only know moving time: pauses are left out, elapsed time = moving time.
 */
export function rideToFit(ride: RideSummary, samples: Sample[]): { name: string; bytes: Uint8Array } {
  if (!samples.length) throw new Error('This ride has no recorded data')
  const start = Math.floor(Date.parse(ride.startedAt) / 1000) - FIT_EPOCH_S
  const durationS = samples[samples.length - 1].tS + 1
  const end = start + durationS
  const max = (key: 'cadence' | 'speed') => samples.reduce<number | null>((m, s) => (s[key] == null ? m : Math.max(m ?? 0, s[key]!)), null)
  const maxSpeed = max('speed')

  const w = createWriter()
  w.message(0, [[0, ENUM, 4], [1, U16, 255], [2, U16, 0], [4, U32, start]]) // file_id: activity, 255 = no registered manufacturer
  w.message(21, [[253, U32, start], [0, ENUM, 0], [1, ENUM, 0]]) // event: timer start
  let meters = 0
  for (const s of samples) {
    meters += (s.speed ?? 0) / 3.6
    w.message(20, [
      [253, U32, start + s.tS],
      [3, U8, s.hr],
      [4, U8, s.cadence],
      [5, U32, meters * 100],
      [6, U16, s.speed == null ? null : (s.speed / 3.6) * 1000],
      [7, U16, s.power]
    ])
  }
  w.message(21, [[253, U32, end], [0, ENUM, 0], [1, ENUM, 4]]) // event: timer stop all

  const totals = (first: number): Field[] => [ // avg_speed … max_power are consecutive fields in lap (13…) and session (14…)
    [254, U16, 0], [253, U32, end], [2, U32, start],
    [7, U32, durationS * 1000], [8, U32, durationS * 1000], [9, U32, meters * 100],
    [first, U16, (meters / durationS) * 1000],
    [first + 1, U16, maxSpeed == null ? null : (maxSpeed / 3.6) * 1000],
    [first + 2, U8, ride.avgHr], [first + 3, U8, ride.maxHr],
    [first + 4, U8, ride.avgCadence], [first + 5, U8, max('cadence')],
    [first + 6, U16, ride.avgPower], [first + 7, U16, ride.maxPower]
  ]
  const work = ride.kj * 1000
  w.message(19, [...totals(13), [41, U32, work], [25, ENUM, CYCLING], [39, ENUM, INDOOR_CYCLING]])
  w.message(18, [...totals(14), [48, U32, work], [5, ENUM, CYCLING], [6, ENUM, INDOOR_CYCLING], [25, U16, 0], [26, U16, 1]])
  w.message(34, [[253, U32, end], [0, U32, durationS * 1000], [1, U16, 1], [2, ENUM, 0], [3, ENUM, 26], [4, ENUM, 1]]) // activity

  const head = [14, 0x20, ...le(2132, 2), ...le(w.data.length, 4), 0x2e, 0x46, 0x49, 0x54] // ".FIT"
  const bytes = new Uint8Array(head.length + 2 + w.data.length + 2)
  bytes.set(head)
  bytes.set(le(fitCrc(head), 2), 12)
  bytes.set(w.data, 14)
  bytes.set(le(fitCrc(bytes.subarray(0, 14 + w.data.length)), 2), 14 + w.data.length)
  return { name: fileName(ride), bytes }
}
