// The few numbers a rider wants while watching something else: the iPad's floating overlay and mini window.
// Calm on purpose: a number changes only when it tells the rider something. The ride screen has the live values.
import { RAMP } from './engine/rampTest'
import { hrZone, type HrZone, type RideView } from './engine'

export interface Glance {
  hr: number | null // last known value; `hrStale` while the strap sends nothing
  hrStale: boolean
  zone: HrZone // 0 = no heart rate yet
  /** The target while the rider holds it, their real power while they don't, null while the trainer is silent. */
  watts: number | null
  off: 'low' | 'high' | null
  timeLabel: string
  time: string
  /** Replaces watts and time when something needs attention. */
  note: { text: string; tone: 'warn' | 'bad' } | null
}

const HR_EVERY_MS = 5000
const WATTS_EVERY_MS = 2000 // while off target
/** This long off target before it shows, so noise and the trainer settling on a new target don't. */
const OFF_AFTER_MS = 5000
const OK_AFTER_MS = 2000

type Hold = 'ok' | 'low' | 'high' | 'silent'

function hold(power: number | null, target: number): Hold {
  if (power == null) return 'silent'
  const tolerance = Math.max(10, target * 0.05)
  return power < target - tolerance ? 'low' : power > target + tolerance ? 'high' : 'ok'
}

function note(v: RideView): Glance['note'] {
  if (v.state === 'autoPaused') return { text: 'Paused – start pedaling', tone: 'warn' }
  if (v.state === 'paused') return { text: 'Paused', tone: 'warn' }
  if (v.ramp?.failInS != null) return { text: `Keep pedalling! ${v.ramp.failInS}`, tone: 'bad' }
  return null
}

function minutes(min: number) {
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} h`
}

/** Minutes, below one minute steps of 10 s, and the last 10 s one by one. */
function countdown(seconds: number) {
  const s = Math.max(0, Math.ceil(seconds))
  if (s > 60) return minutes(Math.ceil(s / 60))
  return `${s > 10 ? Math.ceil(s / 10) * 10 : s} s`
}

function time(v: RideView): [string, string] {
  if (v.ramp) {
    const label = v.ramp.phase === 'ramp' ? 'Step' : v.ramp.phase === 'warmup' ? 'Ramp in' : 'Cool-down'
    return [label, countdown(v.ramp.phaseLeftS ?? RAMP.warmupS)]
  }
  return v.block ? ['Block', countdown(v.block.remainingS)] : ['Time', minutes(Math.floor(v.elapsedS / 60))]
}

/** One per ride: remembers what it shows and since when. */
export function createGlance(maxHr: number, now: () => number = Date.now) {
  let hr: number | null = null
  let hrAt = 0
  let shown: Hold = 'ok'
  let differsSince: number | null = null
  let power = 0
  let powerAt = -Infinity

  return (v: RideView): Glance => {
    const t = now()
    if (v.hr != null && (hr == null || t - hrAt >= HR_EVERY_MS)) {
      hr = v.hr
      hrAt = t
    }

    const current = hold(v.power3s, v.target)
    if (current === shown) differsSince = null
    else {
      differsSince ??= t
      if (t - differsSince >= (current === 'ok' ? OK_AFTER_MS : OFF_AFTER_MS)) {
        shown = current
        differsSince = null
        powerAt = -Infinity
      }
    }
    const off = shown === 'low' || shown === 'high' ? shown : null
    if (off && v.power3s != null && t - powerAt >= WATTS_EVERY_MS) {
      power = Math.round(v.power3s)
      powerAt = t
    }

    const [timeLabel, left] = time(v)
    return {
      hr, hrStale: v.hr == null,
      zone: hr == null ? 0 : (Math.max(1, hrZone(hr, maxHr)) as HrZone),
      watts: shown === 'silent' ? null : off ? power : v.target, off,
      timeLabel, time: left, note: note(v)
    }
  }
}
