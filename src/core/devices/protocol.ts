// What PainCave says to the hardware, independent of the Bluetooth stack (Web Bluetooth or CoreBluetooth).
// Verified byte sequences: docs/spec.md "Hardware findings".
import type { createEmitter } from './emitter'
import { parseBikeData, parseHr, parseRide, pressedShifts } from './parsers'
import type { DeviceKind } from './types'

export type Uuid = number | string // 16-bit number or full 128-bit string

export interface GattCharacteristic {
  subscribe(cb: (v: DataView) => void): Promise<void>
  write(bytes: Uint8Array): Promise<void> // with response
  writeFast(bytes: Uint8Array): Promise<void> // without response
}
export interface Gatt {
  service(uuid: Uuid): Promise<{ characteristic(uuid: Uuid): Promise<GattCharacteristic> }>
}

const ride = (n: number) => `0000000${n}-19ca-4651-86e5-fa29dcdd09d1`
export const SERVICE = { ftms: 0x1826, hr: 0x180d, ride: 0xfc82, rideOld: ride(1) } as const
export const ZWIFT = { company: 0x094a, left: 0x08 } as const // manufacturer data; the left controller relays the right one
const RIDE_ON = [0x52, 0x69, 0x64, 0x65, 0x4f, 0x6e] // ASCII 'RideOn'
const ACK_TIMEOUT_MS = 3000
const FIRMWARE_HINT =
  'Zwift Ride service not found. Controller firmware newer than 1.2.0 hides it – do not update the firmware.'

export function createProtocol(ev: ReturnType<typeof createEmitter>) {
  // --- trainer (FTMS)
  let cp: GattCharacteristic | null = null
  let cpChain = Promise.resolve()
  let ack: (() => void) | null = null
  let ackOp = -1
  let target: number | null = null
  let released = false
  let started = false

  // control point writes one at a time, each waits for its indication
  function control(bytes: number[]) {
    cpChain = cpChain
      .then(async () => {
        if (!cp) return
        const acked = new Promise<void>((res) => {
          ack = res
          setTimeout(res, ACK_TIMEOUT_MS)
        })
        ackOp = bytes[0]
        await cp.write(new Uint8Array(bytes))
        await acked
      })
      .catch((e) => console.warn('FTMS control point', bytes, e))
    return cpChain
  }

  async function setTargetPower(watts: number) {
    target = watts
    released = false
    if (!cp) return // sent on (re)connect
    if (!started) {
      started = true
      await control([0x07])
    }
    const w = Math.round(watts)
    await control([0x05, w & 0xff, (w >> 8) & 0xff])
  }

  async function trainer(gatt: Gatt) {
    const svc = await gatt.service(SERVICE.ftms)
    const c = await svc.characteristic(0x2ad9)
    const data = await svc.characteristic(0x2ad2)
    await c.subscribe((v) => {
      if (v.getUint8(0) !== 0x80 || v.getUint8(1) !== ackOp) return
      if (v.getUint8(2) !== 1) console.warn('FTMS opcode', ackOp, 'result', v.getUint8(2))
      ack?.()
    })
    await data.subscribe((v) => ev.emit('trainer', parseBikeData(v)))
    cp = c
    started = false
    await control([0x00])
    if (target !== null && !released) await setTargetPower(target)
  }

  // --- controller (Zwift Ride)
  let held = 0

  async function controller(gatt: Gatt) {
    const svc = await gatt
      .service(SERVICE.ride)
      .catch(() => gatt.service(SERVICE.rideOld))
      .catch(() => {
        throw new Error(FIRMWARE_HINT)
      })
    const events = await svc.characteristic(ride(2))
    const cmd = await svc.characteristic(ride(3))
    const sync = await svc.characteristic(ride(4))
    held = 0
    await events.subscribe((v) => {
      const s = parseRide(v)
      if (s?.buttons == null) return
      for (const shift of pressedShifts(held, s.buttons)) ev.emit('shift', shift)
      held = s.buttons
    })
    await sync.subscribe(() => {})
    await cmd.writeFast(new Uint8Array(RIDE_ON))
  }

  // --- heart rate
  async function hr(gatt: Gatt) {
    const c = await (await gatt.service(SERVICE.hr)).characteristic(0x2a37)
    await c.subscribe((v) => ev.emit('hr', parseHr(v)))
  }

  return {
    /** Runs after every (re)connect: subscribes and hands over the current target. */
    setup: { trainer, controller, hr } satisfies Record<DeviceKind, (gatt: Gatt) => Promise<void>>,
    /** The link is gone: nothing can be written until the next setup. */
    lost(kind: DeviceKind) {
      if (kind === 'trainer') cp = null
      if (kind === 'controller') held = 0
    },
    setTargetPower,
    /** Minimum resistance (FTMS pause). */
    async release() {
      released = true
      started = false
      await control([0x08, 0x02])
    }
  }
}
