// Ramp test voice coach: decides which clip to say when (clips: src/renderer/public/voice, texts: tools/voice/lines.json).
// Pure: fed the ride view after every update, returns the cues to play. Idempotent per moment (views come
// several times a second), so every cue is keyed and said at most once.
import { RAMP } from './rampTest'
import type { RideView } from './types'

export interface Cue {
  id: string // clip id = file name without .ogg
  urgent?: boolean // cut what is playing and drop the queue
  maxDelayS?: number // drop it if it can't start within this long (stale push lines)
}

export interface CoachHistory {
  lastPeakW: number | null // peak step of the most recent earlier ramp test
  bestPeakW: number | null // highest peak step of all earlier ramp tests
}

type Tier = 'easy' | 'mid' | 'hard' | 'max'
const BAG_SIZE: Record<Tier | '15s', number> = { easy: 6, mid: 6, hard: 8, max: 12, '15s': 5 }
const MAX_STEP_CLIP_W = 600

// Warm-up talk by moving time; the last three count down to the ramp start instead
const WARMUP_AT: [number, string][] = [
  [5, 'warmup-welcome'], [15, 'warmup-protocol'], [35, 'warmup-job'], [47, 'warmup-seated'], [60, 'warmup-erg'], [90, 'warmup-duration'], [150, 'warmup-relax']
]
const WARMUP_LEFT: [number, string][] = [[60, 'warmup-1min'], [30, 'warmup-30s'], [10, 'warmup-10s']]
const WINDOW_S = 4 // a moment still counts this long after its second (views can skip a second)

/** Push tier by how hard the step is for this rider. */
export function tierFor(watts: number, riderFtp: number): Tier {
  const x = watts / riderFtp
  return x < 0.75 ? 'easy' : x < 0.95 ? 'mid' : x <= 1.1 ? 'hard' : 'max'
}

export function createCoach(history: CoachHistory, rng: () => number = Math.random) {
  const said = new Set<string>()
  const bags = new Map<string, string[]>()
  let warned = false // a fail warning is showing
  let episode = 0 // fail warnings so far

  /** Next line of a tier without repeats until all were used. */
  const draw = (tier: Tier | '15s') => {
    let bag = bags.get(tier)
    if (!bag?.length) {
      bag = Array.from({ length: BAG_SIZE[tier] }, (_, i) => `push-${tier}-${i + 1}`)
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1))
        ;[bag[i], bag[j]] = [bag[j], bag[i]]
      }
      bags.set(tier, bag)
    }
    return bag.pop()!
  }
  const once = (key: string, cue: Cue | (() => Cue), out: Cue[]) => {
    if (said.has(key)) return
    said.add(key)
    out.push(typeof cue === 'function' ? cue() : cue)
  }

  return function cues(v: RideView): Cue[] {
    const out: Cue[] = []
    const r = v.ramp
    if (!r || v.state !== 'running') return out

    if (r.phase === 'warmup') {
      for (const [at, id] of WARMUP_AT)
        if (v.elapsedS >= at && v.elapsedS < at + WINDOW_S && (r.phaseLeftS ?? 0) > 70) once(id, { id }, out)
      for (const [left, id] of WARMUP_LEFT)
        if (r.phaseLeftS != null && r.phaseLeftS <= left && r.phaseLeftS > left - WINDOW_S) once(id, { id, maxDelayS: 3 }, out)
      return out
    }

    if (r.phase === 'ramp' && r.stepIndex != null && r.stepWatts != null) {
      const i = r.stepIndex
      const w = r.stepWatts
      // Fail warning: urgent on the way in, again near the end, a cheer if the rider gets back
      if (r.failInS != null) {
        if (!warned) once(`warn1:${++episode}`, { id: 'fail-warn-1', urgent: true }, out)
        else if (r.failInS <= 1) once(`warn2:${episode}`, { id: 'fail-warn-2', urgent: true }, out)
        warned = true
        return out
      }
      if (warned) {
        warned = false
        out.push({ id: 'fail-recovered', urgent: true })
        return out
      }
      if (i === 0) once('step:0', { id: 'ramp-start' }, out)
      else if (w <= MAX_STEP_CLIP_W) once(`step:${i}`, { id: `step-${w}`, maxDelayS: 5 }, out)
      if (i > 0 && !said.has(`moment:${i}`)) {
        const moment =
          history.bestPeakW != null && w > history.bestPeakW && !said.has('moment-record') ? 'moment-record'
          : history.lastPeakW != null && w > history.lastPeakW && history.lastPeakW < (history.bestPeakW ?? 0) && !said.has('moment-last-test') ? 'moment-last-test'
          : w > r.riderFtp && !said.has('moment-ftp') ? 'moment-ftp' // a step late if another moment took this one
          : null
        said.add(`moment:${i}`)
        if (moment) once(moment, { id: moment, maxDelayS: 10 }, out)
      }
      const left = r.phaseLeftS ?? RAMP.stepS
      const tier = tierFor(w, r.riderFtp)
      if (left <= 30 && left > 30 - WINDOW_S && (tier !== 'easy' || i % 2 === 1)) once(`push:${i}`, () => ({ id: draw(tier), maxDelayS: 6 }), out)
      if ((tier === 'hard' || tier === 'max') && left <= 15 && left > 15 - WINDOW_S) once(`p15:${i}`, () => ({ id: draw('15s'), maxDelayS: 4 }), out)
      return out
    }

    if (r.phase === 'cooldown') {
      if (!said.has('end')) {
        said.add('end')
        const res = r.result
        out.push({ id: 'end-done', urgent: true })
        if (res?.ftp == null) out.push({ id: 'end-too-short' })
        else if (res.ftp > res.riderFtp) out.push({ id: 'end-ftp-up' })
        else if (res.ftp < res.riderFtp) out.push({ id: 'end-ftp-down' })
        out.push({ id: 'cooldown-start' })
      }
      const left = r.phaseLeftS ?? 0
      if (left <= 150 && left > 150 - WINDOW_S) once('cooldown-breathe', { id: 'cooldown-breathe', maxDelayS: 10 }, out)
      if (left <= 6 && left > 6 - WINDOW_S) once('cooldown-done', { id: 'cooldown-done' }, out)
    }
    return out
  }
}
