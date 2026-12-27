import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mergeUpdate } from '../renderer/src/ios'
import type { RideView } from '../core/engine'
import { openStore } from '../core/db'
import { createBle } from './ble'
import { createNativeManager, matches } from './devices'
import type { BleCommand } from './native'
import { nativeDb } from './sqlite'

const found = (o: object) => ({ type: 'found' as const, id: 'x', name: '', services: [], manufacturer: '', ...o })

it('lists only the left Zwift Ride controller, trainers and straps', () => {
  expect(matches('controller', found({ manufacturer: '4a0908aabb' }))).toBe(true)
  expect(matches('controller', found({ manufacturer: '4a0907aabb', name: 'Zwift Ride' }))).toBe(false)
  expect(matches('controller', found({ name: 'Zwift Ride' }))).toBe(true)
  expect(matches('trainer', found({ services: ['1826', '1818'] }))).toBe(true)
  expect(matches('trainer', found({ services: ['180D'] }))).toBe(false)
  expect(matches('hr', found({ services: ['180D'] }))).toBe(true)
})

it('merges ride updates and notices missing samples', () => {
  const s = (tS: number) => ({ tS }) as never
  const view = { elapsedS: 1 } as Omit<RideView, 'samples'>
  const old = { ...view, samples: [s(0), s(1)] } as RideView
  expect(mergeUpdate(old, { view, from: 2, samples: [s(2)] })!.samples).toEqual([{ tS: 0 }, { tS: 1 }, { tS: 2 }])
  expect(mergeUpdate(old, { view, from: 0, samples: [s(0)] })!.samples).toEqual([{ tS: 0 }])
  expect(mergeUpdate(old, { view, from: 5, samples: [s(5)] })).toBeNull()
})

it('runs the shared store on the native SQLite bridge', () => {
  const db = new DatabaseSync(':memory:')
  const store = openStore(nativeDb((sql, params) => {
    try {
      if (/;\s*\S/.test(sql)) return db.exec(sql), JSON.stringify({ rows: [], rowid: 0 })
      const st = db.prepare(sql)
      const p = JSON.parse(params)
      if (st.columns().length) return JSON.stringify({ rows: st.all(...p), rowid: 0 })
      return JSON.stringify({ rows: [], rowid: Number(st.run(...p).lastInsertRowid) })
    } catch (e) {
      return JSON.stringify({ error: (e as Error).message })
    }
  }), ':memory:')
  const id = store.rides.start({ mode: 'free', workoutId: null, workoutName: null, blocks: null, ftp: 200 })
  store.rides.appendSamples(id, [{ tS: 0, power: 100, targetPower: 100, cadence: 90, hr: null, speed: 30 }])
  expect(store.rides.get(id)).toMatchObject({ ride: { ftp: 200 }, samples: [{ power: 100, hr: null }] })
  expect(() => nativeDb(() => JSON.stringify({ error: 'boom' })).exec('x')).toThrow('boom')
})

describe('native device manager', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  function setup(stored: Record<string, string> = {}) {
    const log: string[] = []
    let reachable = true
    const ble = createBle((c: BleCommand) => queueMicrotask(() => {
      if (c.op === 'connect') {
        log.push('connect')
        if (reachable) ble.handle({ type: 'connected', id: c.id })
      } else if (c.op === 'disconnect') ble.handle({ type: 'disconnected', id: c.id, error: '' })
      else if ('req' in c) {
        ble.handle({ type: 'done', req: c.req, error: null })
        if (c.op !== 'write') return
        log.push(c.hex)
        if (c.response) ble.handle({ type: 'value', id: c.id, characteristic: c.characteristic, hex: `80${c.hex.slice(0, 2)}01` })
      } else log.push(c.op)
    }))
    ble.handle({ type: 'state', state: 'on' })
    const settings = { get: async (k: string) => stored[k] ?? null, set: async (k: string, v: string) => void (stored[k] = v) }
    const candidates: unknown[] = []
    const m = createNativeManager({ ble, settings, onCandidates: (l) => candidates.push(l) })
    return { ble, m, log, stored, candidates, reach: (on: boolean) => void (reachable = on) }
  }
  const settle = () => vi.advanceTimersByTimeAsync(0)

  it('pairs a trainer, drives ERG and restores the target after a reconnect', async () => {
    const { ble, m, log, stored, candidates } = setup()
    const paired = m.pair('trainer')
    await settle()
    ble.handle(found({ id: 'K', name: 'KICKR', services: ['1826'] }))
    ble.handle(found({ id: 'H', name: 'Strap', services: ['180D'] }))
    expect(candidates).toEqual([[{ id: 'K', name: 'KICKR' }]])
    m.choose('K')
    await paired
    expect(m.status('trainer')).toEqual({ status: 'connected', name: 'KICKR' })
    expect(JSON.parse(stored['device.trainer'])).toEqual({ id: 'K', name: 'KICKR' })
    await m.setTargetPower(150)
    expect(log).toEqual(['scan', 'stopScan', 'connect', '00', '07', '059600'])

    const power: number[] = []
    m.on('trainer', (d) => power.push(d.power))
    ble.handle({ type: 'value', id: 'K', characteristic: '2AD2', hex: '4400ea0bb400ac00' })
    expect(power).toEqual([172])

    log.length = 0
    ble.handle({ type: 'disconnected', id: 'K', error: 'gone' })
    expect(m.status('trainer').status).toBe('searching')
    await settle()
    expect(m.status('trainer').status).toBe('connected')
    expect(log).toEqual(['connect', '00', '07', '059600'])
  })

  it('waits for a stored device without giving up, and forget() ends that', async () => {
    const { ble, m, log, reach } = setup({ 'device.controller': '{"id":"Z","name":"Zwift Ride"}' })
    reach(false)
    await m.connectStored()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(log).toEqual(['connect'])
    expect(m.status('controller').status).toBe('searching')
    ble.handle({ type: 'connected', id: 'Z' })
    await settle()
    expect(m.status('controller').status).toBe('connected')
    expect(log).toEqual(['connect', '526964654f6e']) // RideOn
    const shifts: string[] = []
    m.on('shift', (s) => shifts.push(s))
    ble.handle({ type: 'value', id: 'Z', characteristic: '00000002-19CA-4651-86E5-FA29DCDD09D1', hex: '2308ffdfffff0f' })
    expect(shifts).toEqual(['rightUp'])
    await m.forget('controller')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(m.status('controller')).toEqual({ status: 'none', name: null })
    expect(log).toHaveLength(2)
  })

  it('cancels pairing and reports missing Bluetooth permission', async () => {
    const { ble, m } = setup()
    const p = m.pair('hr')
    await settle()
    m.choose('')
    await expect(p).resolves.toBeUndefined()
    expect(m.status('hr').status).toBe('none')
    ble.handle({ type: 'state', state: 'unauthorized' })
    await expect(m.pair('hr')).rejects.toThrow('may not use Bluetooth')
  })
})
