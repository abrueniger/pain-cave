// CoreBluetooth as promises: turns BleCommands/BleEvents into connect / GATT calls.
import type { Gatt, Uuid } from '../core/devices/protocol'
import type { BleCommand, BleEvent, BleState } from './native'

export type Found = Extract<BleEvent, { type: 'found' }>

const text = (u: Uuid) => (typeof u === 'number' ? u.toString(16).padStart(4, '0') : u).toUpperCase()
export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const fromHex = (s: string) => new DataView(Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16)).buffer)

type Settle = { resolve: () => void; reject: (e: Error) => void }

export function createBle(send: (c: BleCommand) => void) {
  let state: BleState = 'unknown'
  let nextReq = 1
  const requests = new Map<number, Settle & { id: string }>()
  const connecting = new Map<string, Settle[]>()
  const connected = new Set<string>()
  const values = new Map<string, (v: DataView) => void>() // `${id}/${characteristic}`
  let onFound: ((d: Found) => void) | null = null
  let onLost: (id: string) => void = () => {}

  type Request = Extract<BleCommand, { req: number }>
  const request = (id: string, c: { [K in Request['op']]: Omit<Extract<Request, { op: K }>, 'req' | 'id'> }[Request['op']]) =>
    new Promise<void>((resolve, reject) => {
      if (!connected.has(id)) return reject(new Error('Not connected'))
      const req = nextReq++
      requests.set(req, { id, resolve, reject })
      send({ ...c, id, req } as Request)
    })

  return {
    state: () => state,

    handle(e: BleEvent) {
      switch (e.type) {
        case 'state':
          state = e.state
          return
        case 'found':
          onFound?.(e)
          return
        case 'connected':
          connected.add(e.id)
          connecting.get(e.id)?.forEach((w) => w.resolve())
          connecting.delete(e.id)
          return
        case 'disconnected': {
          const was = connected.delete(e.id)
          const error = new Error(e.error || 'Disconnected')
          connecting.get(e.id)?.forEach((w) => w.reject(error))
          connecting.delete(e.id)
          for (const [req, r] of requests) {
            if (r.id !== e.id) continue
            requests.delete(req)
            r.reject(error)
          }
          for (const key of values.keys()) if (key.startsWith(`${e.id}/`)) values.delete(key)
          if (was) onLost(e.id)
          return
        }
        case 'value':
          values.get(`${e.id}/${e.characteristic}`)?.(fromHex(e.hex))
          return
        case 'done': {
          const r = requests.get(e.req)
          requests.delete(e.req)
          if (e.error == null) r?.resolve()
          else r?.reject(new Error(e.error))
        }
      }
    },

    scan(cb: (d: Found) => void) {
      onFound = cb
      send({ op: 'scan' })
      return () => {
        if (onFound !== cb) return
        onFound = null
        send({ op: 'stopScan' })
      }
    },

    /** Resolves once connected; without a timeout CoreBluetooth waits for the device, also in the background. */
    connect: (id: string) =>
      new Promise<void>((resolve, reject) => {
        if (connected.has(id)) return resolve()
        const waiting = connecting.get(id) ?? []
        connecting.set(id, [...waiting, { resolve, reject }])
        if (!waiting.length) send({ op: 'connect', id })
      }),
    disconnect: (id: string) => send({ op: 'disconnect', id }),
    isConnected: (id: string) => connected.has(id),
    onDisconnect(cb: (id: string) => void) {
      onLost = cb
    },

    gatt: (id: string): Gatt => ({
      async service(uuid) {
        const service = text(uuid)
        await request(id, { op: 'service', service })
        return {
          async characteristic(c) {
            const characteristic = text(c)
            const at = { service, characteristic }
            await request(id, { op: 'characteristic', ...at })
            return {
              subscribe(cb) {
                values.set(`${id}/${characteristic}`, cb)
                return request(id, { op: 'subscribe', ...at })
              },
              write: (b) => request(id, { op: 'write', ...at, hex: toHex(b), response: true }),
              writeFast: (b) => request(id, { op: 'write', ...at, hex: toHex(b), response: false })
            }
          }
        }
      }
    })
  }
}
export type Ble = ReturnType<typeof createBle>
