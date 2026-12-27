// DeviceManager on CoreBluetooth. Simpler than Web Bluetooth: a known device is connected by id, and iOS
// completes the connection whenever it shows up — no chooser, no background scans.
import { createEmitter } from '../core/devices/emitter'
import { SERVICE, ZWIFT, createProtocol } from '../core/devices/protocol'
import type { DeviceKind, DeviceManager } from '../core/devices/types'
import type { Api, BluetoothCandidate, StoredDevice } from '../shared/types'
import type { Ble, Found } from './ble'

const KINDS: DeviceKind[] = ['trainer', 'controller', 'hr']
const PAIR_TIMEOUT_MS = 15000
const PAIR_TRIES = 3

const advertises = (d: Found, service: number) => d.services.includes(service.toString(16).toUpperCase())

/** Does this advertisement belong in the pairing list for `kind`? */
export function matches(kind: DeviceKind, d: Found): boolean {
  if (kind === 'trainer') return advertises(d, SERVICE.ftms)
  if (kind === 'hr') return advertises(d, SERVICE.hr)
  // Manufacturer data starts with the company id (little endian). Without it the name has to do.
  const company = [ZWIFT.company & 0xff, ZWIFT.company >> 8].map((b) => b.toString(16).padStart(2, '0')).join('')
  if (d.manufacturer.startsWith(company)) return parseInt(d.manufacturer.slice(4, 6), 16) === ZWIFT.left
  return !d.manufacturer && d.name === 'Zwift Ride'
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const within = <T>(p: Promise<T>, ms: number, message: string) => {
  let t: ReturnType<typeof setTimeout>
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error(message)), ms)
    })
  ]).finally(() => clearTimeout(t))
}

export function createNativeManager(o: {
  ble: Ble
  settings: Pick<Api['settings'], 'get' | 'set'>
  onCandidates: (list: BluetoothCandidate[]) => void
}): DeviceManager {
  const { ble, settings } = o
  const ev = createEmitter()
  const protocol = createProtocol(ev)
  const stored: Partial<Record<DeviceKind, StoredDevice>> = {}
  const turn: Record<DeviceKind, number> = { trainer: 0, controller: 0, hr: 0 } // the newest keep()/forget() wins
  let pick: ((id: string) => void) | null = null

  /** Connects and sets up a device; retries until it works, `tries` ran out or something newer took over. */
  async function keep(kind: DeviceKind, dev: StoredDevice, tries = Infinity) {
    const me = ++turn[kind]
    const current = () => turn[kind] === me
    protocol.lost(kind)
    ev.setStatus(kind, 'searching', dev.name)
    for (let n = 1; current(); n++) {
      try {
        const link = ble.connect(dev.id)
        await (tries === Infinity ? link : within(link, PAIR_TIMEOUT_MS, 'The device does not answer. Wake it and try again.'))
        if (!current()) return
        await protocol.setup[kind](ble.gatt(dev.id))
        if (!current()) return
        if (!ble.isConnected(dev.id)) throw new Error('Disconnected')
        ev.setStatus(kind, 'connected', dev.name)
        return
      } catch (e) {
        if (!current()) return
        protocol.lost(kind)
        ble.disconnect(dev.id)
        if (n >= tries) throw e
        console.warn('connect', kind, String(e))
        await sleep(Math.min(1000 * 2 ** n, 16000))
      }
    }
  }
  const keepOn = (kind: DeviceKind, dev: StoredDevice) => void keep(kind, dev).catch((e) => console.error('keep', kind, String(e)))

  ble.onDisconnect((id) => {
    for (const kind of KINDS) {
      const dev = stored[kind]
      // while keep() is still setting up, it notices by itself
      if (dev?.id === id && ev.status(kind).status === 'connected') keepOn(kind, dev)
    }
  })

  return {
    status: ev.status,
    on: ev.on,

    async pair(kind) {
      const state = ble.state()
      if (state === 'unauthorized') throw new Error('PainCave may not use Bluetooth. Allow it in the iPad’s Settings under Privacy & Security → Bluetooth.')
      if (state === 'off') throw new Error('Bluetooth is off. Turn it on in Control Center.')
      if (state === 'unsupported') throw new Error('This device has no Bluetooth LE.')
      pick?.('')
      const found = new Map<string, string>()
      const stop = ble.scan((d) => {
        if (!matches(kind, d) || found.get(d.id) === d.name) return
        found.set(d.id, d.name)
        o.onCandidates([...found].map(([id, name]) => ({ id, name })))
      })
      const id = await new Promise<string>((resolve) => {
        pick = resolve
      })
      pick = null
      stop()
      if (!id) return
      const old = stored[kind]
      if (old && old.id !== id) ble.disconnect(old.id)
      const dev = { id, name: found.get(id) || kind }
      stored[kind] = dev
      await settings.set(`device.${kind}`, JSON.stringify(dev))
      try {
        await keep(kind, dev, PAIR_TRIES)
      } catch (e) {
        keepOn(kind, dev) // it is stored: go on trying in the background
        throw e
      }
    },

    choose(id) {
      pick?.(id)
    },

    async connectStored() {
      for (const kind of KINDS) {
        const dev: StoredDevice | null = JSON.parse((await settings.get(`device.${kind}`)) || 'null')
        if (!dev) continue
        stored[kind] = dev
        keepOn(kind, dev)
      }
    },

    async forget(kind) {
      const dev = stored[kind]
      turn[kind]++
      stored[kind] = undefined
      protocol.lost(kind)
      if (dev) ble.disconnect(dev.id)
      ev.setStatus(kind, 'none', null)
      await settings.set(`device.${kind}`, '')
    },

    setTargetPower: protocol.setTargetPower,
    release: protocol.release
  }
}
