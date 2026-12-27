import { api } from '../api'
import type { StoredDevice } from '../../../shared/types'
import { createEmitter } from '../../../core/devices/emitter'
import { SERVICE, ZWIFT, createProtocol, type Gatt } from '../../../core/devices/protocol'
import type { DeviceKind, DeviceManager } from '../../../core/devices/types'

const KINDS: DeviceKind[] = ['trainer', 'controller', 'hr']
const OPTIONS: Record<DeviceKind, RequestDeviceOptions> = {
  trainer: { filters: [{ services: [SERVICE.ftms] }] },
  controller: {
    // left controller only, it relays the right one's buttons
    filters: [
      { manufacturerData: [{ companyIdentifier: ZWIFT.company, dataPrefix: new Uint8Array([ZWIFT.left]) }] },
      { name: 'Zwift Ride' }
    ],
    optionalServices: [SERVICE.ride, SERVICE.rideOld, 'battery_service']
  },
  hr: { filters: [{ services: [SERVICE.hr] }] }
}
const SEARCH_TIMEOUT_MS = 15000
const RETRY_MS = 20000
const RETRY_MAX_MS = 60000 // back off to 1 min while a stored device stays away (scanning competes with live connections)

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const webGatt = (server: BluetoothRemoteGATTServer): Gatt => ({
  async service(uuid) {
    const svc = await server.getPrimaryService(uuid)
    return {
      async characteristic(id) {
        const c = await svc.getCharacteristic(id)
        return {
          async subscribe(cb) {
            c.oncharacteristicvaluechanged = (e) => cb((e.target as BluetoothRemoteGATTCharacteristic).value!)
            await c.startNotifications()
          },
          write: (b) => c.writeValueWithResponse(b as BufferSource),
          writeFast: (b) => c.writeValueWithoutResponse(b as BufferSource)
        }
      }
    }
  }
})

/**
 * Electron only reports a chooser (select-bluetooth-device) once a device shows up, so a chooser
 * cancelled before that can't be closed right away. It's flagged instead and cancelled at its first
 * candidate event; a newer requestDevice() also drops it.
 */
let abandoned = false

function requestDevice(opts: RequestDeviceOptions) {
  abandoned = false
  return navigator.bluetooth.requestDevice(opts)
}

/** requestDevice() run by main with a user gesture (no click needed). */
async function viaGesture(opts: RequestDeviceOptions) {
  let device: BluetoothDevice | undefined
  let error: unknown = new Error('requestDevice did not run')
  const w = window as unknown as { __paincaveGesture?: () => Promise<void> }
  w.__paincaveGesture = () =>
    requestDevice(opts).then(
      d => {
        device = d
      },
      e => {
        error = e
      }
    )
  await api.bluetooth.runWithGesture()
  if (!device) throw error
  return device
}

const isCancel = (e: unknown) => (e as Error)?.name === 'NotFoundError'
const cancelled = () => new DOMException('Chooser cancelled', 'NotFoundError')

export function createBluetoothManager(): DeviceManager {
  const ev = createEmitter()
  api.bluetooth.onCandidates(() => {
    if (abandoned) api.bluetooth.select('')
  })
  const stored: Partial<Record<DeviceKind, StoredDevice>> = {}
  const devs: Partial<Record<DeviceKind, BluetoothDevice>> = {}
  const busy = new Set<DeviceKind>()
  let chosen: string | null = null
  let abort: (() => void) | null = null // settles the pending chooser
  let cancelPair: (() => void) | null = null // settles pair() while it still waits for its turn
  let searching = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryDelay = RETRY_MS

  // only one requestDevice() may be pending
  let lock: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(fn: () => Promise<T>) => {
    const p = lock.then(fn)
    lock = p.catch(() => {})
    return p
  }

  /** A chooser that abort() settles at once, even while Chromium still has it open (see `abandoned`). */
  function request(opts: RequestDeviceOptions, gesture: boolean) {
    return new Promise<BluetoothDevice>((resolve, reject) => {
      const me = () => {
        abandoned = true
        api.bluetooth.select('')
        reject(cancelled())
      }
      abort = me
      ;(gesture ? requestDevice(opts) : viaGesture(opts)).then(resolve, reject).finally(() => {
        if (abort === me) abort = null
      })
    })
  }

  const protocol = createProtocol(ev)

  // --- connection handling
  const name = (kind: DeviceKind) => devs[kind]?.name ?? stored[kind]?.name ?? null

  /** Connects a kept device, retrying with backoff (stale connections on Windows). */
  async function use(kind: DeviceKind, device: BluetoothDevice, attempts: number) {
    devs[kind] = device
    device.ongattserverdisconnected = () => {
      if (devs[kind] !== device || busy.has(kind)) return
      protocol.lost(kind)
      use(kind, device, 6).catch(e => console.warn('reconnect', kind, e))
    }
    busy.add(kind)
    ev.setStatus(kind, 'searching', name(kind))
    try {
      for (let n = 1; devs[kind] === device; n++) {
        try {
          await protocol.setup[kind](webGatt(await device.gatt!.connect()))
          ev.setStatus(kind, 'connected', name(kind))
          return
        } catch (e) {
          device.gatt!.disconnect()
          if (n >= attempts) throw e
          await sleep(Math.min(1000 * 2 ** n, 16000))
        }
      }
    } catch (e) {
      if (devs[kind] === device) {
        devs[kind] = undefined // the background search takes over
        ev.setStatus(kind, 'none', name(kind))
      }
      throw e
    } finally {
      busy.delete(kind)
    }
  }

  /** Looks for a stored device via the chooser and auto-selects it. */
  async function find(kind: DeviceKind) {
    const want = stored[kind]
    if (!want || devs[kind]) return
    ev.setStatus(kind, 'searching', want.name)
    let done = false
    const pick = (id: string) => {
      if (done) return
      done = true
      api.bluetooth.select(id)
    }
    const off = api.bluetooth.onCandidates(list => {
      if (list.some(c => c.id === want.id)) pick(want.id)
    })
    const timer = setTimeout(() => !done && abort?.(), SEARCH_TIMEOUT_MS)
    try {
      const device = await request(OPTIONS[kind], false)
      if (stored[kind] === want) await use(kind, device, 3)
    } catch (e) {
      if (!isCancel(e)) console.warn('connect', kind, e)
      if (stored[kind] === want && !devs[kind]) ev.setStatus(kind, 'none', want.name)
    } finally {
      off()
      clearTimeout(timer)
    }
  }

  async function searchStored() {
    if (searching) return
    searching = true
    try {
      for (const kind of KINDS) await exclusive(() => find(kind))
    } finally {
      searching = false
    }
  }

  const missing = () => KINDS.filter((k) => stored[k] && !devs[k]?.gatt?.connected).length

  /** Background search for stored devices that aren't connected: 20 s, doubling to 1 min while nothing new turns up; paused while the window is hidden. */
  function scheduleRetry() {
    clearTimeout(retryTimer)
    retryTimer = setTimeout(async () => {
      const before = missing()
      if (before && !document.hidden) await searchStored()
      const after = missing()
      retryDelay = after && after >= before ? Math.min(retryDelay * 2, RETRY_MAX_MS) : RETRY_MS
      scheduleRetry()
    }, retryDelay)
  }

  async function readStored(kind: DeviceKind): Promise<StoredDevice | undefined> {
    try {
      return JSON.parse((await api.settings.get(`device.${kind}`)) || 'null') ?? undefined
    } catch {
      return undefined
    }
  }

  return {
    status: ev.status,
    on: ev.on,

    async pair(kind) {
      abort?.() // a background search gives way
      chosen = null
      let stop = false
      const stopped = new Promise<never>((_, reject) => {
        cancelPair = () => {
          stop = true
          reject(cancelled())
        }
      })
      let device: BluetoothDevice
      try {
        device = await Promise.race([
          stopped,
          exclusive(() => (stop ? Promise.reject(cancelled()) : request(OPTIONS[kind], !!navigator.userActivation?.isActive)))
        ])
      } catch (e) {
        if (isCancel(e)) return
        throw e
      } finally {
        cancelPair = null
      }
      const old = devs[kind]
      if (old && old !== device) {
        devs[kind] = undefined
        old.gatt?.disconnect()
      }
      stored[kind] = { id: chosen ?? device.id, name: device.name ?? kind }
      await api.settings.set(`device.${kind}`, JSON.stringify(stored[kind]))
      if (old === device && device.gatt?.connected) ev.setStatus(kind, 'connected', name(kind))
      else await use(kind, device, 3)
    },

    choose(candidateId) {
      chosen = candidateId || null
      if (candidateId) return api.bluetooth.select(candidateId)
      cancelPair?.()
      abort?.()
    },

    async connectStored() {
      for (const kind of KINDS) {
        stored[kind] = await readStored(kind)
        if (!devs[kind]) ev.setStatus(kind, stored[kind] ? 'searching' : 'none', stored[kind]?.name ?? null)
      }
      void searchStored()
      scheduleRetry()
    },

    async forget(kind) {
      const d = devs[kind]
      stored[kind] = undefined
      devs[kind] = undefined
      protocol.lost(kind)
      d?.gatt?.disconnect()
      ev.setStatus(kind, 'none', null)
      await api.settings.set(`device.${kind}`, '')
    },

    setTargetPower: protocol.setTargetPower,
    release: protocol.release
  }
}
