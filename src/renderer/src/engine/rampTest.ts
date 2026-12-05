// Ramp test (Zwift protocol): warm-up, open-ended 1-min steps, failure detection, cool-down.
// Pure state + per-second tick; the ride controller owns time, devices and storage.
import type { Block, RampResult, Sample } from '../../../shared/types'
import type { ResolvedBlock } from './types'

export const RAMP = {
  warmupS: 300,
  warmupW: 80,
  skipWarmupAfterS: 120,
  startW: 100,
  stepW: 20,
  stepS: 60,
  cooldownS: 300,
  cooldownW: 50,
  minSteps: 3, // fewer completed steps: no FTP
  // Failure: in ERG the trainer holds power by raising resistance as cadence drops, so cadence is the main signal
  stallRpm: 50, // below this for stallS → failed
  stallS: 5,
  stopS: 3, // cadence 0 for this long → failed
  resumeRpm: 60, // stall counter resets only at/above this (hysteresis)
  lowPower: 0.85, // 3 s power below 85 % of target for lowPowerS → failed …
  lowPowerS: 5,
  graceS: 10, // … but not in the first 10 s of a step or after a resume (trainer still ramping)
  warnAfterS: 2 // show the "keep pedalling" countdown from here
} as const

export type RampPhase = 'warmup' | 'ramp' | 'cooldown'

export interface RampState {
  phase: RampPhase
  rampStartS: number // moving time the first step starts (RAMP.warmupS unless the warm-up was skipped)
  rampEndS: number | null // moving time the ramp ended (failure, "I'm done" or ride end)
  graceUntilS: number
  stall: number // consecutive fresh seconds below stallRpm (not reset between stallRpm and resumeRpm)
  stop: number // consecutive fresh seconds at 0 rpm
  low: number // consecutive fresh seconds below lowPower × target, outside the grace
  result: RampResult | null
}

export interface RampTickInput {
  tS: number // moving time now
  fresh: boolean // trainer data is current; stale data freezes the failure counters
  cadence: number | null
  power3s: number | null
}

export const createRamp = (): RampState => ({
  phase: 'warmup', rampStartS: RAMP.warmupS, rampEndS: null, graceUntilS: 0, stall: 0, stop: 0, low: 0, result: null
})

export const stepWatts = (index: number) => RAMP.startW + RAMP.stepW * index
/** Index of the step running at tS (ramp phase), or the step the ramp ended in. */
export const stepIndexAt = (r: RampState, tS: number) =>
  Math.max(0, Math.floor(((r.rampEndS != null ? Math.min(tS, r.rampEndS - 1) : tS) - r.rampStartS) / RAMP.stepS))

export function rampTarget(r: RampState, tS: number): number {
  if (r.phase === 'warmup') return RAMP.warmupW
  if (r.phase === 'cooldown') return RAMP.cooldownW
  return stepWatts(stepIndexAt(r, tS))
}

/** Seconds until the test ends by itself if the rider doesn't recover; null = no warning. */
export function failInS(r: RampState): number | null {
  if (r.phase !== 'ramp') return null
  const left = [
    r.stall >= RAMP.warnAfterS ? RAMP.stallS - r.stall : null,
    r.low >= RAMP.warnAfterS ? RAMP.lowPowerS - r.low : null,
    r.stop >= 1 ? RAMP.stopS - r.stop : null
  ].filter((x): x is number => x != null)
  return left.length ? Math.max(0, Math.min(...left)) : null
}

/** Starts the ramp now instead of after the full warm-up (allowed after RAMP.skipWarmupAfterS). */
export function skipWarmup(r: RampState, tS: number): boolean {
  if (r.phase !== 'warmup' || tS < RAMP.skipWarmupAfterS) return false
  r.rampStartS = tS
  startRamp(r, tS)
  return true
}

/** After a pause the trainer needs a moment to get back to the target: no power-based failure meanwhile. */
export function graceAfterResume(r: RampState, tS: number) {
  r.graceUntilS = Math.max(r.graceUntilS, tS + RAMP.graceS)
}

function startRamp(r: RampState, tS: number) {
  r.phase = 'ramp'
  r.graceUntilS = tS + RAMP.graceS
}

/** Advance one second. Returns true when the rider just failed (the caller then calls endRamp). */
export function tickRamp(r: RampState, input: RampTickInput): boolean {
  const { tS } = input
  if (r.phase === 'warmup') {
    if (tS >= r.rampStartS) startRamp(r, tS)
    return false
  }
  if (r.phase !== 'ramp') return false
  if ((tS - r.rampStartS) % RAMP.stepS === 0) r.graceUntilS = Math.max(r.graceUntilS, tS + RAMP.graceS)
  if (!input.fresh || input.cadence == null) return false
  // Armed only once the first step is done: nobody fails at 100 W, early dips are settling in
  if (tS - r.rampStartS < RAMP.stepS) return false

  const c = input.cadence
  r.stop = c === 0 ? r.stop + 1 : 0
  r.stall = c < RAMP.stallRpm ? r.stall + 1 : c >= RAMP.resumeRpm ? 0 : r.stall
  const target = rampTarget(r, tS)
  const lowNow = tS >= r.graceUntilS && input.power3s != null && input.power3s < RAMP.lowPower * target
  r.low = lowNow ? r.low + 1 : 0
  return r.stop >= RAMP.stopS || r.stall >= RAMP.stallS || r.low >= RAMP.lowPowerS
}

/** Best average over `window` seconds; windows with more than `maxGaps` missing samples don't count. */
export function bestAverage(power: (number | null)[], window: number, maxGaps = 5): number | null {
  let best: number | null = null
  let sum = 0
  let gaps = 0
  for (let i = 0; i < power.length; i++) {
    const p = power[i]
    if (p == null) gaps++
    else sum += p
    if (i >= window) {
      const out = power[i - window]
      if (out == null) gaps--
      else sum -= out
    }
    if (i >= window - 1 && gaps <= maxGaps) {
      const avg = sum / (window - gaps)
      if (best == null || avg > best) best = avg
    }
  }
  return best == null ? null : Math.round(best)
}

/** Ends the ramp at tS (failure, "I'm done" or ride end) and computes the result from the ramp's samples. */
export function endRamp(r: RampState, tS: number, samples: Sample[], riderFtp: number): RampResult {
  const steps = Math.max(0, Math.floor((tS - r.rampStartS) / RAMP.stepS))
  r.rampEndS = tS
  r.phase = 'cooldown'
  r.stall = r.stop = r.low = 0
  const power = samples.filter((s) => s.tS >= r.rampStartS && s.tS < tS).map((s) => s.power)
  const best1minW = bestAverage(power, 60)
  r.result = {
    ftp: steps >= RAMP.minSteps && best1minW != null ? Math.round(0.75 * best1minW) : null,
    best1minW,
    steps,
    peakW: stepWatts(stepIndexAt(r, tS)),
    riderFtp
  }
  return r.result
}

/** Plan as the chart and the stored ride see it. Running: a few steps ahead; ended: what was ridden. */
export function rampBlocks(r: RampState, tS: number, final = false): ResolvedBlock[] {
  const warmupS = Math.min(r.rampStartS, final && r.phase === 'warmup' ? tS : r.rampStartS)
  const blocks: ResolvedBlock[] = [{ type: 'steady', durationS: warmupS, watts: RAMP.warmupW, label: 'Warm-up' }]
  if (final && r.phase === 'warmup') return blocks.filter((b) => b.durationS > 0)
  const step = (i: number, durationS: number): ResolvedBlock => ({ type: 'steady', durationS, watts: stepWatts(i), label: `Step ${i + 1}` })
  if (r.rampEndS == null) {
    const ahead = r.phase === 'warmup' ? 3 : stepIndexAt(r, tS) + 3
    for (let i = 0; i < ahead; i++) blocks.push(step(i, RAMP.stepS))
    return blocks
  }
  const rampS = r.rampEndS - r.rampStartS
  for (let i = 0; i * RAMP.stepS < rampS; i++) blocks.push(step(i, Math.min(RAMP.stepS, rampS - i * RAMP.stepS)))
  const cooldownS = final ? Math.min(RAMP.cooldownS, Math.max(0, tS - r.rampEndS)) : RAMP.cooldownS
  if (cooldownS > 0) blocks.push({ type: 'steady', durationS: cooldownS, watts: RAMP.cooldownW, label: 'Cool-down' })
  return blocks
}

/** Profile for thumbnails: warm-up, `steps` steps, cool-down. */
export const rampPreview = (steps = 12): Block[] => [
  { type: 'steady', durationS: RAMP.warmupS, watts: RAMP.warmupW },
  ...Array.from({ length: steps }, (_, i): Block => ({ type: 'steady', durationS: RAMP.stepS, watts: stepWatts(i) })),
  { type: 'steady', durationS: RAMP.cooldownS, watts: RAMP.cooldownW }
]

/** True once the cool-down has run its full length. */
export const cooldownDone = (r: RampState, tS: number) => r.rampEndS != null && tS - r.rampEndS >= RAMP.cooldownS
