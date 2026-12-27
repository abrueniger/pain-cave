import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api, Block, PowerUnit, Sample, Workout } from '../../shared/types'
import type { DeviceEvents, DeviceManager, TrainerData } from '../devices/types'
import { blockAt, createRideController, hrZone, planTargetAt, type ResolvedBlock } from './index'

const blocks: ResolvedBlock[] = [
  { type: 'steady', durationS: 10, watts: 150 },
  { type: 'ramp', durationS: 10, startWatts: 100, endWatts: 200 }
]

describe('plan', () => {
  it('computes steady, ramp and end', () => {
    expect(planTargetAt(blocks, 0)).toBe(150)
    expect(planTargetAt(blocks, 9)).toBe(150)
    expect(planTargetAt(blocks, 10)).toBe(100)
    expect(planTargetAt(blocks, 15)).toBe(150)
    expect(planTargetAt(blocks, 19)).toBe(190)
    expect(planTargetAt(blocks, 20)).toBeNull()
    expect(planTargetAt([{ type: 'ramp', durationS: 3, startWatts: 100, endWatts: 101 }], 1)).toBe(100)
  })

  it('reports the block position', () => {
    expect(blockAt(blocks, 4)).toEqual({ index: 0, count: 2, block: blocks[0], remainingS: 6, next: blocks[1] })
    expect(blockAt(blocks, 10)).toMatchObject({ index: 1, remainingS: 10, next: null })
    expect(blockAt(blocks, 20)).toBeNull()
  })
})

describe('hrZone', () => {
  it('uses % of max HR (175)', () => {
    const z = (bpm: number | null) => hrZone(bpm, 175)
    expect([z(null), z(87), z(88), z(104), z(105), z(122), z(123), z(139), z(140), z(157), z(158), z(200)]).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5
    ])
  })
})

function setup(mode: 'free' | 'planned' | 'ramp', b: Block[] = blocks, unit: PowerUnit = 'watts') {
  const handlers: { [E in keyof DeviceEvents]?: DeviceEvents[E][] } = {}
  const devices = {
    on(e: keyof DeviceEvents, cb: never) {
      ;(handlers[e] ??= [] as never[]).push(cb)
      return () => {}
    },
    setTargetPower: vi.fn(async () => {}),
    release: vi.fn(async () => {})
  } as unknown as DeviceManager & { setTargetPower: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> }
  const stored: Sample[] = []
  const rides = {
    start: vi.fn(async () => 7),
    appendSamples: vi.fn(async (_id: number, s: Sample[]) => void stored.push(...s)),
    finish: vi.fn(async () => {}),
    delete: vi.fn(async () => {})
  }
  const api = { rides } as unknown as Api
  const workout: Workout | null =
    mode === 'planned' ? { id: 1, name: 'W', unit, category: null, blocks: b, createdAt: '', updatedAt: '' } : null
  const ctrl = createRideController({ devices, api, mode, workout, maxHr: 175, ftp: 250 })
  const emit = <E extends keyof DeviceEvents>(e: E, ...args: Parameters<DeviceEvents[E]>) =>
    handlers[e]?.forEach((cb) => (cb as (...a: unknown[]) => void)(...args))
  const pedal = (d: Partial<TrainerData> = {}) => emit('trainer', { power: 200, cadence: 90, speedKmh: 30, ...d })
  // advance n seconds, delivering a trainer reading before every tick
  const ride = async (n: number, d: Partial<TrainerData> = {}) => {
    for (let i = 0; i < n; i++) {
      pedal(d)
      await vi.advanceTimersByTimeAsync(1000)
    }
  }
  const lastSent = () => devices.setTargetPower.mock.calls.at(-1)?.[0]
  return { ctrl, devices, rides, stored, emit, pedal, ride, lastSent }
}

describe('ride controller', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('free ride: starts at 100 W and clamps shifts to 50..1000', async () => {
    const { ctrl, emit, lastSent, rides } = setup('free')
    await ctrl.start()
    expect(rides.start).toHaveBeenCalledWith({ mode: 'free', workoutId: null, workoutName: null, blocks: null, ftp: 250 })
    expect(lastSent()).toBe(100)
    emit('shift', 'leftDown')
    expect(ctrl.view().target).toBe(50)
    emit('shift', 'rightDown')
    expect(ctrl.view().target).toBe(50)
    for (let i = 0; i < 25; i++) emit('shift', 'leftUp')
    expect(ctrl.view().target).toBe(1000)
    expect(lastSent()).toBe(1000)
    emit('shift', 'rightDown')
    expect(lastSent()).toBe(990)
  })

  it('planned: offset is carried into later blocks', async () => {
    const { ctrl, emit, ride, lastSent } = setup('planned')
    await ctrl.start()
    expect(lastSent()).toBe(150)
    emit('shift', 'rightUp')
    emit('shift', 'rightUp')
    expect(ctrl.view()).toMatchObject({ target: 170, planTarget: 150, offset: 20 })
    await ride(15)
    expect(ctrl.view()).toMatchObject({ elapsedS: 15, target: 170, planTarget: 150, offset: 20 })
    expect(lastSent()).toBe(170)
    expect(ctrl.view().block).toMatchObject({ index: 1, remainingS: 5 })
  })

  it('auto-pauses after >15 s without cadence and resumes on pedaling', async () => {
    const { ctrl, devices, ride, pedal, lastSent } = setup('free')
    await ctrl.start()
    await ride(2)
    await ride(14, { cadence: 0, power: 0 })
    expect(ctrl.view().state).toBe('running') // a short break doesn't pause
    expect(devices.release).not.toHaveBeenCalled()
    await ride(2, { cadence: 0, power: 0 })
    expect(ctrl.view().state).toBe('autoPaused')
    expect(devices.release).toHaveBeenCalled()
    const t = ctrl.view().elapsedS
    await vi.advanceTimersByTimeAsync(5000)
    expect(ctrl.view().elapsedS).toBe(t)
    devices.setTargetPower.mockClear()
    pedal()
    expect(ctrl.view().state).toBe('running')
    expect(lastSent()).toBe(100)
    await ride(2)
    expect(ctrl.view().elapsedS).toBe(t + 2)
  })

  it('does not auto-pause before the first pedal stroke', async () => {
    const { ctrl, ride } = setup('free')
    await ctrl.start()
    await vi.advanceTimersByTimeAsync(60000)
    expect(ctrl.view()).toMatchObject({ state: 'running', elapsedS: 60 })
    await ride(2)
    await ride(16, { cadence: 0, power: 0 })
    expect(ctrl.view().state).toBe('autoPaused')
  })

  it('catches up on seconds missed while the timers were suspended', async () => {
    const { ctrl, ride, pedal, stored, lastSent } = setup('planned')
    await ctrl.start()
    await ride(5)
    vi.setSystemTime(Date.now() + 8000) // timers frozen for 8 s, then the trainer wakes the app
    pedal({ power: 111 })
    expect(ctrl.view()).toMatchObject({ elapsedS: 13, block: { index: 1 } })
    expect(lastSent()).toBe(130)
    await ctrl.end()
    expect(stored.map((s) => s.tS)).toEqual([...Array(13).keys()])
    expect(stored.slice(5).map((s) => s.power)).toEqual([200, null, null, null, null, null, null, null]) // a reading counts for 3 s
  })

  it('a long gap without the trainer auto-pauses after 15 s instead of counting on', async () => {
    const { ctrl, ride, pedal } = setup('free')
    await ctrl.start()
    await ride(5)
    vi.setSystemTime(Date.now() + 600_000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ctrl.view().state).toBe('autoPaused')
    expect(ctrl.view().elapsedS).toBeLessThanOrEqual(20)
    pedal()
    expect(ctrl.view().state).toBe('running')
  })

  it('manual pause is not ended by pedaling, only by resume()', async () => {
    const { ctrl, ride, devices } = setup('free')
    await ctrl.start()
    await ride(2)
    ctrl.pause()
    expect(devices.release).toHaveBeenCalled()
    ctrl.shift(10)
    devices.setTargetPower.mockClear()
    await ride(5)
    expect(ctrl.view()).toMatchObject({ state: 'paused', elapsedS: 2, target: 110 })
    expect(devices.setTargetPower).not.toHaveBeenCalled()
    ctrl.resume()
    expect(ctrl.view().state).toBe('running')
    expect(devices.setTargetPower).toHaveBeenCalledWith(110)
  })

  it('planned: sends ramp targets and ends after the last block', async () => {
    const { ctrl, ride, rides, stored, devices } = setup('planned')
    await ctrl.start()
    await ride(12)
    expect(devices.setTargetPower.mock.calls.map((c) => c[0])).toEqual([150, 100, 110, 120])
    await ride(8)
    expect(ctrl.view().state).toBe('finished')
    expect(stored).toHaveLength(20)
    expect(stored.map((s) => s.tS)).toEqual([...Array(20).keys()])
    expect(stored[15].targetPower).toBe(150)
    expect(rides.finish).toHaveBeenCalledWith(7, expect.objectContaining({ durationS: 20 }))
  })

  it('planned % FTP: resolves intervals and stores the resolved plan', async () => {
    const plan: Block[] = [
      { type: 'steady', durationS: 3, watts: 60 },
      { type: 'intervals', repeat: 2, onS: 2, onWatts: 120, offS: 1, offWatts: 50 }
    ]
    const { ctrl, ride, rides, devices } = setup('planned', plan, 'ftp')
    const resolved = [
      { type: 'steady', durationS: 3, watts: 150 },
      { type: 'steady', durationS: 2, watts: 300, label: 'Interval 1/2 · on' },
      { type: 'steady', durationS: 1, watts: 125, label: 'Interval 1/2 · off' },
      { type: 'steady', durationS: 2, watts: 300, label: 'Interval 2/2 · on' },
      { type: 'steady', durationS: 1, watts: 125, label: 'Interval 2/2 · off' }
    ]
    expect(ctrl.view()).toMatchObject({ blocks: resolved, totalRemainingS: 9, target: 150 })
    await ctrl.start()
    expect(rides.start).toHaveBeenCalledWith({ mode: 'planned', workoutId: 1, workoutName: 'W', blocks: resolved, ftp: 250 })
    await ride(4)
    expect(ctrl.view().block).toMatchObject({ index: 1, count: 5, block: resolved[1], next: resolved[2] })
    await ride(5)
    expect(ctrl.view().state).toBe('finished')
    expect(devices.setTargetPower.mock.calls.map((c) => c[0])).toEqual([150, 300, 125, 300, 125])
  })

  it('flushes samples every 5 s and computes stats', async () => {
    const { ctrl, ride, emit, rides, stored } = setup('free')
    await ctrl.start()
    await ride(2, { power: 100, cadence: 80 })
    emit('hr', 120)
    await ride(3, { power: 300, cadence: 100 })
    expect(rides.appendSamples).toHaveBeenCalledTimes(1)
    expect(stored).toHaveLength(5)
    await ride(1, { power: 200 })
    await ctrl.end()
    expect(stored).toHaveLength(6)
    const stats = { durationS: 6, avgPower: 217, maxPower: 300, avgHr: 120, maxHr: 120, avgCadence: 92, kj: 1.3 }
    expect(ctrl.view().stats).toEqual(stats)
    expect(rides.finish).toHaveBeenCalledWith(7, stats)
    expect(ctrl.view().power3s).toBe(250)
    await ctrl.discard()
    expect(rides.delete).toHaveBeenCalledWith(7)
  })

  it('ramp test: warm-up, skip, steps, fails on a 5 s stall, cool-down, then stores the ridden plan and result', async () => {
    const { ctrl, rides, ride, lastSent } = setup('ramp')
    await ctrl.start({ ftp: 230 })
    expect(rides.start).toHaveBeenCalledWith({ mode: 'ramp', workoutId: null, workoutName: 'Ramp test', blocks: null, ftp: 230 })
    expect(lastSent()).toBe(80)
    await ride(119)
    expect(ctrl.view().ramp).toMatchObject({ phase: 'warmup', canSkipWarmup: false, phaseLeftS: 181 })
    await ride(1)
    expect(ctrl.view().ramp!.canSkipWarmup).toBe(true)
    ctrl.skipWarmup()
    expect(lastSent()).toBe(100)
    ctrl.shift(50) // ignored during the ramp
    expect(ctrl.view().target).toBe(100)
    await ride(60 * 6, { power: 1000 }) // 6 steps, power always above target
    expect(ctrl.view().ramp).toMatchObject({ phase: 'ramp', stepIndex: 6, stepWatts: 220, nextWatts: 240 })
    expect(lastSent()).toBe(220)
    await ride(4, { cadence: 40, power: 220 })
    expect(ctrl.view().ramp).toMatchObject({ phase: 'ramp', failInS: 1 })
    await ride(1, { cadence: 40, power: 220 })
    const r = ctrl.view().ramp!
    expect(r.phase).toBe('cooldown')
    expect(r.result).toMatchObject({ steps: 6, peakW: 220, riderFtp: 230, ftp: 750 })
    expect(lastSent()).toBe(50)
    await ride(300)
    expect(ctrl.view().state).toBe('finished')
    const [, , extra] = rides.finish.mock.calls[0] as unknown as [number, unknown, { blocks: ResolvedBlock[]; ramp: unknown }]
    expect(extra.ramp).toEqual(r.result)
    expect(extra.blocks.map((b) => b.durationS)).toEqual([120, 60, 60, 60, 60, 60, 60, 5, 300])
  })

  it('ramp test: "I\'m done" ends the ramp; End mid-ramp still stores a result', async () => {
    const a = setup('ramp')
    await a.ctrl.start()
    await a.ride(300 + 200)
    a.ctrl.rampDone()
    expect(a.ctrl.view().ramp).toMatchObject({ phase: 'cooldown', result: { steps: 3, peakW: 160 } })
    const b = setup('ramp')
    await b.ctrl.start()
    await b.ride(300 + 130)
    await b.ctrl.end()
    const [, , extra] = b.rides.finish.mock.calls[0] as unknown as [number, unknown, { ramp: { steps: number; ftp: number | null } }]
    expect(extra.ramp).toMatchObject({ steps: 2, ftp: null })
  })
})
