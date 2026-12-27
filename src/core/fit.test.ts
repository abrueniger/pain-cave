import { describe, expect, it } from 'vitest'
import type { RideSummary, Sample } from '../shared/types'
import { rideStats } from './engine'
import { fitCrc, rideToFit } from './fit'

const samples: Sample[] = Array.from({ length: 600 }, (_, i) => ({
  tS: i, power: 150 + (i % 3), targetPower: 150, cadence: 89.5, hr: i < 10 ? null : 130, speed: 36
}))
const ride: RideSummary = {
  id: 1, startedAt: '2026-09-26T07:30:00.400Z', endedAt: '2026-09-26T07:45:00.000Z', mode: 'planned', workoutId: 1,
  workoutName: 'Over/Under: 3x9', blocks: null, ftp: 200, ramp: null, ...rideStats(samples, 600)
}
const START = Date.parse('2026-09-26T07:30:00Z') / 1000 - 631065600

/** Minimal FIT reader: message number → list of { field number: value }, "no data" left out. */
function read(b: Uint8Array) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const layouts: { num: number; fields: number[][] }[] = []
  const out: Record<number, Record<number, number>[]> = {}
  let p = b[0]
  const end = p + v.getUint32(4, true)
  while (p < end) {
    const head = b[p++]
    if (head & 0x40) {
      const n = b[p + 4]
      layouts[head & 15] = { num: v.getUint16(p + 2, true), fields: Array.from({ length: n }, (_, i) => [...b.slice(p + 5 + 3 * i, p + 8 + 3 * i)]) }
      p += 5 + 3 * n
      continue
    }
    const { num, fields } = layouts[head & 15]
    const m: Record<number, number> = {}
    for (const [field, size] of fields) {
      const x = size === 1 ? b[p] : size === 2 ? v.getUint16(p, true) : v.getUint32(p, true)
      if (x !== 256 ** size - 1) m[field] = x
      p += size
    }
    ;(out[num] ??= []).push(m)
  }
  expect(p).toBe(end)
  return out
}

describe('rideToFit', () => {
  it('writes a valid container', () => {
    const { bytes } = rideToFit(ride, samples)
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('.FIT')
    expect(new DataView(bytes.buffer).getUint32(4, true)).toBe(bytes.length - 16)
    expect(fitCrc(bytes.slice(0, 14))).toBe(0) // a CRC over data + its CRC is 0
    expect(fitCrc(bytes)).toBe(0)
  })

  it('carries power, heart rate, cadence, speed and distance per second', () => {
    const records = read(rideToFit(ride, samples).bytes)[20]
    expect(records).toHaveLength(600)
    expect(records[0]).toEqual({ 253: START, 4: 90, 5: 1000, 6: 10000, 7: 150 }) // no heart rate yet
    expect(records[599]).toEqual({ 253: START + 599, 3: 130, 4: 90, 5: 600000, 6: 10000, 7: 152 })
  })

  it('sums up an indoor ride without the pauses', () => {
    const m = read(rideToFit(ride, samples).bytes)
    expect(m[0]).toEqual([{ 0: 4, 1: 255, 2: 0, 4: START }])
    expect(m[18]).toEqual([expect.objectContaining({
      2: START, 253: START + 600, 5: 2, 6: 6, 7: 600000, 8: 600000, 9: 600000,
      14: 10000, 15: 10000, 16: 130, 17: 130, 18: 90, 19: 90, 20: 151, 21: 152, 48: 90600
    })])
    expect(m[19]).toHaveLength(1)
    expect(m[34]).toHaveLength(1)
  })

  it('copes with missing sensors, odd values and gaps after a crash', () => {
    const odd: Sample[] = [
      { tS: 0, power: null, targetPower: 100, cadence: null, hr: null, speed: null },
      { tS: 5, power: -3, targetPower: 100, cadence: 300, hr: 120, speed: 18 }
    ]
    const m = read(rideToFit({ ...ride, endedAt: null, avgHr: null, maxHr: null }, odd).bytes)
    expect(m[20]).toEqual([{ 253: START, 5: 0 }, { 253: START + 5, 3: 120, 4: 254, 5: 500, 6: 5000, 7: 0 }])
    expect(m[18][0]).toMatchObject({ 7: 6000 })
    expect(m[18][0]).not.toHaveProperty('16')
    expect(() => rideToFit(ride, [])).toThrow('no recorded data')
  })

  it('gives the same bytes every time and a safe file name', () => {
    expect(rideToFit(ride, samples)).toEqual(rideToFit(ride, samples))
    expect(rideToFit(ride, samples).name).toMatch(/^PainCave 2026-09-26 \d{4} Over Under 3x9\.fit$/)
    expect(rideToFit({ ...ride, mode: 'free', workoutName: null }, samples).name).toMatch(/Free ride\.fit$/)
  })
})
