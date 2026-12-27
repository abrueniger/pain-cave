import { FREE_RIDE_START_WATTS, LIMITS } from '../../shared/types'
import type { Api, RideMode, RideStats, Sample, Workout } from '../../shared/types'
import type { DeviceManager, Shift, TrainerData } from '../devices/types'
import { blockAt, planTargetAt, resolvePlan, workoutDurationS } from './plan'
import {
  RAMP, cooldownDone, createRamp, endRamp, failInS, graceAfterResume, rampBlocks, rampTarget, skipWarmup, stepIndexAt, stepWatts, tickRamp
} from './rampTest'
import type { HrZone, RampView, RideController, RideState, RideView } from './types'

const SHIFT_W: Record<Shift, number> = { leftUp: 50, leftDown: -50, rightUp: 10, rightDown: -10 }
const TRAINER_FRESH_MS = 3000
const HR_FRESH_MS = 5000
const AUTO_PAUSE_MS = 15000 // without cadence; only once the rider has pedaled
const FLUSH_EVERY = 5

const clamp = (w: number) => Math.min(LIMITS.maxWatts, Math.max(LIMITS.minWatts, Math.round(w)))
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)

export function hrZone(bpm: number | null, maxHr: number): HrZone {
  if (bpm == null) return 0
  return [50, 60, 70, 80, 90].filter((pct) => bpm * 100 >= maxHr * pct).length as HrZone
}

export function rideStats(samples: Sample[], durationS: number): RideStats {
  const power = samples.flatMap((s) => (s.power == null ? [] : [s.power]))
  const hr = samples.flatMap((s) => (s.hr == null ? [] : [s.hr]))
  const cadence = samples.flatMap((s) => (s.cadence == null ? [] : [s.cadence]))
  const sumPower = power.reduce((a, b) => a + b, 0)
  return {
    durationS,
    avgPower: Math.round(mean(power) ?? 0),
    maxPower: power.length ? Math.max(...power) : 0,
    avgHr: hr.length ? Math.round(mean(hr)!) : null,
    maxHr: hr.length ? Math.max(...hr) : null,
    avgCadence: Math.round(mean(cadence) ?? 0),
    kj: Math.round(sumPower / 100) / 10
  }
}

export function createRideController(opts: {
  devices: DeviceManager
  api: Pick<Api, 'rides'>
  mode: RideMode
  workout: Workout | null // required when mode === 'planned'
  maxHr: number
  ftp: number // resolves % FTP workouts; stored with the ride
  tickMs?: number // 1000; shorter only to fast-forward simulated rides
}): RideController {
  const { devices, api, mode, maxHr } = opts
  let ftp = opts.ftp
  const blocks = mode === 'planned' ? (opts.workout ? resolvePlan(opts.workout, ftp) : []) : null
  const totalS = blocks ? workoutDurationS(blocks) : 0
  const ramp = mode === 'ramp' ? createRamp() : null

  let state: RideState = 'ready'
  let rideId: number | null = null
  let elapsedS = 0
  let freeTarget: number = FREE_RIDE_START_WATTS
  let offset = 0
  let sent: number | null = null
  let ending = false
  let lastPedalAt = 0
  let pedaled = false // no auto-pause before the first pedal stroke
  let trainer: { d: TrainerData; at: number } | null = null
  let hr: { bpm: number; at: number } | null = null
  let powers: { w: number; at: number }[] = []
  const samples: Sample[] = []
  let pending: Sample[] = []
  let flushing: Promise<void> = Promise.resolve()
  const tickMs = opts.tickMs ?? 1000
  let timer: ReturnType<typeof setInterval> | null = null
  let nextTickAt = 0
  const subs = new Set<(v: RideView) => void>()

  const planNow = () => (ramp ? rampTarget(ramp, elapsedS) : blocks ? planTargetAt(blocks, elapsedS) : null)
  const target = () => {
    if (ramp) return clamp(rampTarget(ramp, elapsedS) + (ramp.phase === 'ramp' ? 0 : offset)) // no shifting during the ramp
    if (!blocks) return freeTarget
    const p = planNow()
    return p == null ? (sent ?? LIMITS.minWatts) : clamp(p + offset)
  }
  const planBlocks = () => (ramp ? rampBlocks(ramp, elapsedS) : blocks)
  const freshTrainer = (now: number) => (trainer && now - trainer.at < TRAINER_FRESH_MS ? trainer.d : null)
  const power3s = (now: number) => mean(powers.filter((p) => now - p.at < TRAINER_FRESH_MS).map((p) => p.w))

  const rampView = (): RampView | null => {
    if (!ramp) return null
    const { phase, rampStartS, rampEndS } = ramp
    const i = phase === 'ramp' ? stepIndexAt(ramp, elapsedS) : null
    return {
      phase,
      riderFtp: ftp,
      stepIndex: i,
      stepWatts: i == null ? null : stepWatts(i),
      nextWatts: i == null ? null : stepWatts(i + 1),
      phaseLeftS:
        phase === 'warmup' ? rampStartS - elapsedS
        : phase === 'ramp' ? RAMP.stepS - ((elapsedS - rampStartS) % RAMP.stepS)
        : Math.max(0, (rampEndS ?? elapsedS) + RAMP.cooldownS - elapsedS),
      canSkipWarmup: phase === 'warmup' && elapsedS >= RAMP.skipWarmupAfterS && state === 'running',
      failInS: failInS(ramp),
      result: ramp.result
    }
  }
  /** Ends the ramp now (failure, "I'm done" or ride end) and switches to the cool-down. */
  const finishRamp = () => {
    if (!ramp || ramp.phase !== 'ramp') return
    endRamp(ramp, elapsedS, samples, ftp)
    offset = 0
  }
  const send = (w: number) => {
    sent = w
    devices.setTargetPower(w).catch((e) => console.error('setTargetPower failed', e))
  }
  const release = () => {
    devices.release().catch((e) => console.error('release failed', e))
  }

  const flush = () => {
    if (rideId == null || !pending.length) return flushing
    const id = rideId
    const batch = pending
    pending = []
    flushing = flushing.then(() =>
      api.rides.appendSamples(id, batch).catch((e) => {
        console.error('appendSamples failed', e)
        pending = batch.concat(pending) // retried with the next flush
      })
    )
    return flushing
  }

  let current: RideView
  const buildView = (): RideView => {
    const now = Date.now()
    const fresh = freshTrainer(now)
    const bpm = hr && now - hr.at < HR_FRESH_MS ? hr.bpm : null
    const p3 = power3s(now)
    const plan = planBlocks()
    return {
      state,
      mode,
      workoutName: opts.workout?.name ?? null,
      blocks: plan,
      elapsedS,
      target: target(),
      planTarget: planNow(),
      offset: blocks || ramp ? offset : 0,
      power3s: p3 == null ? null : Math.round(p3),
      cadence: fresh ? fresh.cadence : null,
      hr: bpm,
      hrZone: hrZone(bpm, maxHr),
      block: plan ? blockAt(plan, elapsedS) : null,
      totalRemainingS: blocks ? Math.max(0, totalS - elapsedS) : null,
      samples: samples.slice(),
      stats: rideStats(samples, elapsedS),
      rideId,
      ramp: rampView()
    }
  }
  const emit = () => {
    current = buildView()
    subs.forEach((cb) => cb(current))
  }
  current = buildView()

  /** One second of ride time, due at `at`. */
  const step = (at: number) => {
    if (pedaled && at - lastPedalAt > AUTO_PAUSE_MS) {
      state = 'autoPaused'
      release()
      return
    }
    const t = freshTrainer(at)
    const s: Sample = {
      tS: elapsedS,
      power: t?.power ?? null,
      targetPower: target(),
      cadence: t?.cadence ?? null,
      hr: hr && at - hr.at < HR_FRESH_MS ? hr.bpm : null,
      speed: t?.speedKmh ?? null
    }
    samples.push(s)
    pending.push(s)
    elapsedS += 1
    if (pending.length >= FLUSH_EVERY) void flush()
    if (blocks && elapsedS >= totalS) void end()
    if (ramp) {
      if (tickRamp(ramp, { tS: elapsedS, fresh: t != null, cadence: t?.cadence ?? null, power3s: power3s(at) })) finishRamp()
      if (cooldownDone(ramp, elapsedS)) void end()
    }
  }

  /**
   * Runs every second that is due by the wall clock. The timer alone isn't enough: a background app gets
   * its timers late or not at all, so device data also calls this and missed seconds are caught up.
   */
  const advance = () => {
    if (!timer) return
    const now = Date.now()
    if (nextTickAt - now > 2 * tickMs) nextTickAt = now + tickMs // the system clock was set back
    const due = now + Math.min(20, tickMs / 10) // timers may fire a moment early
    if (due < nextTickAt) return
    while (nextTickAt <= due && !ending) {
      if (state === 'running') step(nextTickAt)
      nextTickAt += tickMs
    }
    if (ending) return // end() emits once the ride is stored
    if (state === 'running' && (blocks || ramp) && target() !== sent) send(target())
    emit()
  }

  const offs = [
    devices.on('trainer', (d) => {
      advance() // seconds before this reading belong to the old one
      const now = Date.now()
      trainer = { d, at: now }
      powers = powers.filter((p) => now - p.at < TRAINER_FRESH_MS)
      powers.push({ w: d.power, at: now })
      if (d.cadence > 0) {
        lastPedalAt = now
        if (state === 'running') pedaled = true
        if (state === 'autoPaused' && !ending) {
          state = 'running'
          if (ramp) graceAfterResume(ramp, elapsedS)
          send(target())
          emit()
        }
      }
    }),
    devices.on('hr', (bpm) => {
      advance()
      hr = { bpm, at: Date.now() }
    }),
    devices.on('shift', (s) => ctrl.shift(SHIFT_W[s]))
  ]

  async function end() {
    if (state === 'ready' || state === 'finished' || ending) return
    ending = true
    if (timer) clearInterval(timer)
    timer = null
    finishRamp() // ended mid-ramp: the result counts up to here
    release()
    await flush()
    const stats = rideStats(samples, elapsedS)
    // 'finished' only once the stats are stored: the summary screen reads them from the DB
    if (rideId != null) {
      await (ramp
        ? api.rides.finish(rideId, stats, { blocks: rampBlocks(ramp, elapsedS, true), ramp: ramp.result })
        : api.rides.finish(rideId, stats)
      ).catch((e) => console.error('finish failed', e))
    }
    state = 'finished'
    emit()
  }

  const ctrl: RideController = {
    view: () => current,
    subscribe(cb) {
      subs.add(cb)
      return () => void subs.delete(cb)
    },
    async start(o) {
      if (state !== 'ready') return
      if (o?.ftp) ftp = o.ftp
      rideId = await api.rides.start({
        mode,
        workoutId: opts.workout?.id ?? null,
        workoutName: ramp ? 'Ramp test' : opts.workout?.name ?? null,
        blocks,
        ftp
      })
      state = 'running'
      lastPedalAt = Date.now()
      send(target())
      nextTickAt = Date.now() + tickMs
      timer = setInterval(advance, tickMs)
      emit()
    },
    pause() {
      if (state !== 'running' && state !== 'autoPaused') return
      state = 'paused'
      release()
      emit()
    },
    resume() {
      if (state !== 'paused' && state !== 'autoPaused') return
      state = 'running'
      lastPedalAt = Date.now()
      if (ramp) graceAfterResume(ramp, elapsedS)
      send(target())
      emit()
    },
    end,
    async discard() {
      if (rideId != null) await api.rides.delete(rideId)
    },
    shift(delta) {
      if (state === 'finished') return
      if (ramp?.phase === 'ramp') return
      if (blocks || ramp) {
        const p = planNow()
        if (p == null) return
        offset = clamp(p + offset + delta) - p
      } else {
        freeTarget = clamp(freeTarget + delta)
      }
      if (state === 'running' && target() !== sent) send(target())
      emit()
    },
    skipWarmup() {
      if (!ramp || state !== 'running' || !skipWarmup(ramp, elapsedS)) return
      offset = 0
      send(target())
      emit()
    },
    rampDone() {
      if (!ramp || ramp.phase !== 'ramp' || state === 'finished') return
      finishRamp()
      if (state === 'running') send(target())
      emit()
    },
    dispose() {
      offs.forEach((off) => off())
      if (state !== 'ready' && state !== 'finished') end().catch((e) => console.error('end failed', e))
      if (timer) clearInterval(timer)
      timer = null
      subs.clear()
    }
  }
  return ctrl
}

export * from './plan'
export type * from './types'
