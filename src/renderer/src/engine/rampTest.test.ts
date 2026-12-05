import { describe, expect, it } from 'vitest'
import type { Sample } from '../../../shared/types'
import {
  RAMP, bestAverage, cooldownDone, createRamp, endRamp, failInS, graceAfterResume, rampBlocks, rampTarget, skipWarmup, stepIndexAt, tickRamp
} from './rampTest'

const ok = { fresh: true, cadence: 90, power3s: 300 }
/** Ticks from..to (inclusive) with the given input; returns the tS at which the ramp failed, if any. */
function run(r = createRamp(), from: number, to: number, input: Partial<typeof ok> | ((tS: number) => Partial<typeof ok>) = {}) {
  for (let tS = from; tS <= to; tS++) {
    const extra = typeof input === 'function' ? input(tS) : input
    if (tickRamp(r, { tS, ...ok, power3s: rampTarget(r, tS), ...extra })) return tS
  }
  return null
}
const R0 = RAMP.warmupS // ramp start

describe('ramp test', () => {
  it('warms up, then steps +20 W every minute from 100 W', () => {
    const r = createRamp()
    expect(rampTarget(r, 0)).toBe(80)
    run(r, 1, R0)
    expect(r.phase).toBe('ramp')
    expect(rampTarget(r, R0)).toBe(100)
    expect(rampTarget(r, R0 + 59)).toBe(100)
    expect(rampTarget(r, R0 + 60)).toBe(120)
    expect(rampTarget(r, R0 + 6 * 60 + 5)).toBe(220)
    expect(stepIndexAt(r, R0 + 6 * 60)).toBe(6)
  })

  it('skips the warm-up only after 2 min', () => {
    const r = createRamp()
    expect(skipWarmup(r, 119)).toBe(false)
    expect(skipWarmup(r, 120)).toBe(true)
    expect(r.phase).toBe('ramp')
    expect(rampTarget(r, 120)).toBe(100)
    expect(rampTarget(r, 180)).toBe(120)
  })

  it('a 1 s dip does nothing; 5 s below 50 rpm ends it', () => {
    const r = createRamp()
    run(r, 1, R0 + 120)
    expect(run(r, R0 + 121, R0 + 121, { cadence: 40 })).toBeNull()
    expect(run(r, R0 + 122, R0 + 130)).toBeNull() // recovered (≥ 60 rpm resets)
    expect(r.stall).toBe(0)
    expect(run(r, R0 + 131, R0 + 140, { cadence: 45 })).toBe(R0 + 135)
  })

  it('cadence between 50 and 60 rpm holds the stall counter (hysteresis)', () => {
    const r = createRamp()
    run(r, 1, R0 + 120)
    run(r, R0 + 121, R0 + 123, { cadence: 45 })
    expect(r.stall).toBe(3)
    run(r, R0 + 124, R0 + 126, { cadence: 55 })
    expect(r.stall).toBe(3)
    expect(run(r, R0 + 127, R0 + 130, { cadence: 45 })).toBe(R0 + 128)
  })

  it('stopping pedalling ends it after 3 s', () => {
    const r = createRamp()
    run(r, 1, R0 + 100)
    expect(run(r, R0 + 101, R0 + 110, { cadence: 0, power3s: 0 })).toBe(R0 + 103)
  })

  it('low power ends it after 5 s, but not in the first 10 s of a step or after a resume', () => {
    const r = createRamp()
    run(r, 1, R0 + 179)
    // R0+180 starts step 4 (160 W): 10 s grace
    expect(run(r, R0 + 180, R0 + 189, { power3s: 100 })).toBeNull()
    expect(run(r, R0 + 190, R0 + 199, { power3s: 100 })).toBe(R0 + 194)

    const p = createRamp()
    run(p, 1, R0 + 200)
    graceAfterResume(p, R0 + 200)
    expect(run(p, R0 + 201, R0 + 209, { power3s: 50 })).toBeNull()
  })

  it('is not armed during the first step, and stale data freezes the counters', () => {
    const r = createRamp()
    run(r, 1, R0 - 1)
    expect(run(r, R0, R0 + 59, { cadence: 0, power3s: 0 })).toBeNull()
    run(r, R0 + 60, R0 + 80)
    run(r, R0 + 81, R0 + 82, { cadence: 0 })
    expect(r.stop).toBe(2)
    expect(run(r, R0 + 83, R0 + 100, { fresh: false, cadence: 0 })).toBeNull()
    expect(r.stop).toBe(2)
  })

  it('warns with a countdown before it ends', () => {
    const r = createRamp()
    run(r, 1, R0 + 100)
    run(r, R0 + 101, R0 + 101, { cadence: 40 })
    expect(failInS(r)).toBeNull()
    run(r, R0 + 102, R0 + 102, { cadence: 40 })
    expect(failInS(r)).toBe(3)
    run(r, R0 + 103, R0 + 103, { cadence: 0 })
    expect(failInS(r)).toBe(2) // stop counter is the closest
  })

  it('result: 75 % of the best minute, ≥ 3 steps, and the ridden blocks', () => {
    const r = createRamp()
    const samples: Sample[] = []
    const end = R0 + 6 * 60 + 30 // in step 7 (220 W)
    for (let tS = 0; tS < end; tS++) {
      samples.push({ tS, power: rampTarget(r, tS), targetPower: rampTarget(r, tS), cadence: 90, hr: null, speed: null })
      tickRamp(r, { tS: tS + 1, ...ok, power3s: rampTarget(r, tS + 1) })
    }
    const res = endRamp(r, end, samples, 200)
    expect(res).toEqual({ ftp: Math.round(0.75 * 210), best1minW: 210, steps: 6, peakW: 220, riderFtp: 200 })
    expect(r.phase).toBe('cooldown')
    expect(rampTarget(r, end)).toBe(50)

    const blocks = rampBlocks(r, end + 120, true)
    expect(blocks[0]).toMatchObject({ durationS: 300, watts: 80 })
    expect(blocks.slice(1, -1).map((b) => [b.durationS, b.type === 'steady' && b.watts])).toEqual([
      [60, 100], [60, 120], [60, 140], [60, 160], [60, 180], [60, 200], [30, 220]
    ])
    expect(blocks.at(-1)).toMatchObject({ durationS: 120, watts: 50 })
    expect(cooldownDone(r, end + 299)).toBe(false)
    expect(cooldownDone(r, end + 300)).toBe(true)
  })

  it('too short a ramp gives no FTP', () => {
    const r = createRamp()
    run(r, 1, R0 + 150)
    expect(endRamp(r, R0 + 150, [], 200)).toMatchObject({ ftp: null, steps: 2, peakW: 140 })
  })

  it('best average skips windows with too many gaps', () => {
    expect(bestAverage([100, 200, 300], 2)).toBe(250)
    expect(bestAverage([100, null, 300], 2, 0)).toBeNull()
    expect(bestAverage([100, null, 300], 2, 1)).toBe(300)
    expect(bestAverage([100], 60)).toBeNull()
  })

  it('blocks while running show a few steps ahead', () => {
    const r = createRamp()
    expect(rampBlocks(r, 10).map((b) => b.durationS)).toEqual([300, 60, 60, 60])
    run(r, 1, R0 + 130)
    expect(rampBlocks(r, R0 + 130)).toHaveLength(1 + 5)
    expect(rampBlocks(createRamp(), 42, true)).toEqual([{ type: 'steady', durationS: 42, watts: 80, label: 'Warm-up' }])
  })
})
