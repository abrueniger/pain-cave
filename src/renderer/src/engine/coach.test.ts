import { describe, expect, it } from 'vitest'
import { createCoach, tierFor, type CoachHistory } from './coach'
import { RAMP, stepWatts } from './rampTest'
import type { RampView, RideView } from './types'

const R0 = RAMP.warmupS
/** Minimal view at moving time tS of an uninterrupted ramp test ending at endS (cool-down after). */
function view(tS: number, o: { endS?: number; riderFtp?: number; failInS?: number | null; ftp?: number | null } = {}): RideView {
  const riderFtp = o.riderFtp ?? 200
  const endS = o.endS ?? Infinity
  const phase = tS < R0 ? 'warmup' : tS < endS ? 'ramp' : 'cooldown'
  const i = phase === 'ramp' ? Math.floor((tS - R0) / RAMP.stepS) : null
  const ramp: RampView = {
    phase,
    riderFtp,
    stepIndex: i,
    stepWatts: i == null ? null : stepWatts(i),
    nextWatts: i == null ? null : stepWatts(i + 1),
    phaseLeftS: phase === 'warmup' ? R0 - tS : phase === 'ramp' ? RAMP.stepS - ((tS - R0) % RAMP.stepS) : endS + RAMP.cooldownS - tS,
    canSkipWarmup: false,
    failInS: phase === 'ramp' ? (o.failInS ?? null) : null,
    result: phase === 'cooldown' ? { ftp: o.ftp === undefined ? 210 : o.ftp, best1minW: 280, steps: 9, peakW: 280, riderFtp } : null
  }
  return { state: 'running', elapsedS: tS, ramp } as RideView
}

/** All clip ids said from..to, calling the coach several times per second like the UI does. */
function ride(history: CoachHistory, from: number, to: number, o: Parameters<typeof view>[1] = {}, coach = createCoach(history, () => 0.5)) {
  const out: { t: number; id: string }[] = []
  for (let t = from; t <= to; t++) for (let k = 0; k < 3; k++) for (const c of coach(view(t, o))) out.push({ t, id: c.id })
  return out
}
const none: CoachHistory = { lastPeakW: null, bestPeakW: null }

describe('voice coach', () => {
  it('explains the test during the warm-up, then counts down', () => {
    const ids = ride(none, 0, R0 - 1).map((x) => x.id)
    expect(ids).toEqual([
      'warmup-welcome', 'warmup-protocol', 'warmup-job', 'warmup-seated', 'warmup-erg', 'warmup-duration', 'warmup-relax',
      'warmup-1min', 'warmup-30s', 'warmup-10s'
    ])
  })

  it('announces every step once and pushes harder the closer it gets to the FTP', () => {
    const said = ride(none, R0, R0 + 8 * 60 - 1, { riderFtp: 200 })
    const ids = said.map((x) => x.id)
    expect(ids.filter((id) => id.startsWith('step-') || id === 'ramp-start')).toEqual([
      'ramp-start', 'step-120', 'step-140', 'step-160', 'step-180', 'step-200', 'step-220', 'step-240'
    ])
    const pushes = said.filter((x) => x.id.startsWith('push-'))
    // easy (< 150 W) only every second step: 120 W; mid: 160, 180; hard: 200, 220; max: 240 — plus 15 s lines from 200 W
    expect(pushes.map((x) => x.id.replace(/-\d+$/, ''))).toEqual([
      'push-easy', 'push-mid', 'push-mid', 'push-hard', 'push-15s', 'push-hard', 'push-15s', 'push-max', 'push-15s'
    ])
    expect(pushes.find((x) => x.id.startsWith('push-mid'))!.t).toBe(R0 + 3 * 60 + 30)
    expect(ids).toContain('moment-ftp') // 220 W > 200 W
  })

  it('never repeats a push line until the tier is used up', () => {
    const tiers = ride(none, R0, R0 + 40 * 60, { riderFtp: 100 }).filter((x) => x.id.startsWith('push-max'))
    expect(new Set(tiers.slice(0, 12).map((x) => x.id)).size).toBe(12)
  })

  it('moments: record beats last test beats FTP', () => {
    expect(ride({ lastPeakW: 260, bestPeakW: 260 }, R0, R0 + 12 * 60).map((x) => x.id).filter((id) => id.startsWith('moment'))).toEqual(['moment-ftp', 'moment-record'])
    expect(ride({ lastPeakW: 240, bestPeakW: 300 }, R0, R0 + 12 * 60, { riderFtp: 250 }).map((x) => x.id).filter((id) => id.startsWith('moment')))
      .toEqual(['moment-last-test', 'moment-ftp', 'moment-record'])
  })

  it('warns urgently, again at the last second, and cheers a recovery', () => {
    const coach = createCoach(none)
    ride(none, 0, R0 + 120, {}, coach)
    expect(coach(view(R0 + 121, { failInS: 3 }))).toEqual([{ id: 'fail-warn-1', urgent: true }])
    expect(coach(view(R0 + 122, { failInS: 2 }))).toEqual([])
    expect(coach(view(R0 + 123, { failInS: 1 }))).toEqual([{ id: 'fail-warn-2', urgent: true }])
    expect(coach(view(R0 + 124))).toEqual([{ id: 'fail-recovered', urgent: true }])
    expect(coach(view(R0 + 125, { failInS: 3 }))).toEqual([{ id: 'fail-warn-1', urgent: true }]) // next episode
  })

  it('congratulates at the end, then the cool-down', () => {
    const endS = R0 + 9 * 60 + 12
    const end = (ftp: number | null) => ride(none, endS, endS + RAMP.cooldownS, { endS, ftp }).map((x) => x.id)
    expect(end(210)).toEqual(['end-done', 'end-ftp-up', 'cooldown-start', 'cooldown-breathe', 'cooldown-done'])
    expect(end(180)[1]).toBe('end-ftp-down')
    expect(end(null)[1]).toBe('end-too-short')
    expect(end(200).slice(0, 2)).toEqual(['end-done', 'cooldown-start'])
  })

  it('stays quiet while paused', () => {
    expect(createCoach(none)({ ...view(5), state: 'paused' } as RideView)).toEqual([])
  })

  it('tiers', () => {
    expect([140, 150, 189, 190, 220, 221].map((w) => tierFor(w, 200))).toEqual(['easy', 'mid', 'mid', 'hard', 'hard', 'max'])
  })
})
