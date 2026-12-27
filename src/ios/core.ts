// The app core on iOS. Runs in JavaScriptCore inside the app process, not in the web view: iOS freezes web
// views in the background, but wakes the app for Bluetooth data. So rides, storage and voice live here.
import doc from '../../tools/voice/lines.json'
import { openStore } from '../core/db'
import { rideToFit } from '../core/fit'
import { createFakeManager } from '../core/devices/fake'
import type { DeviceKind } from '../core/devices/types'
import { createGlance } from '../core/glance'
import { openRide, type RideApi, type RideSession } from '../core/session'
import { createVoice, type Caption } from '../core/voice'
import type { RideMode } from '../shared/types'
import { createBle, toHex } from './ble'
import { createNativeManager } from './devices'
import type { RideInfo, RideUpdate, UiEvent } from './messages'
import type { BleCommand, BleEvent, Native } from './native'
import { nativeDb } from './sqlite'

declare const native: Native

const message = (args: unknown[]) =>
  args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a))).join(' ')
globalThis.console = Object.fromEntries(
  ['debug', 'log', 'info', 'warn', 'error'].map((level) => [level, (...a: unknown[]) => native.log(level, message(a))])
) as unknown as Console

const emit = (e: UiEvent) => native.emit(JSON.stringify(e))

// --- storage
const store = openStore(nativeDb((sql, params) => native.sql(sql, params)), native.dbPath)
type Fn = (...args: any[]) => unknown
const { workouts, rides, stats, achievements, settings } = store
const groups: Record<string, Record<string, Fn>> = { workouts, rides, stats, achievements, settings }
const asyncApi = Object.fromEntries(
  Object.entries(groups).map(([g, fns]) => [
    g, Object.fromEntries(Object.entries(fns).map(([name, fn]) => [name, async (...a: unknown[]) => fn(...a)]))
  ])
) as unknown as RideApi

// --- devices
const ble = createBle((c: BleCommand) => native.ble(JSON.stringify(c)))
const devices = native.fake
  ? createFakeManager(native.tickMs || 1000)
  : createNativeManager({ ble, settings: asyncApi.settings, onCandidates: (list) => emit({ type: 'candidates', list }) })
const KINDS: DeviceKind[] = ['trainer', 'controller', 'hr']
const emitStatus = () => KINDS.forEach((kind) => emit({ type: 'status', kind, ...devices.status(kind) }))
devices.on('status', (kind, status, name) => emit({ type: 'status', kind, status, name }))

// --- voice
let clip = 0
let clipOn: { playing(): void; ended(): void } | null = null
const voice = createVoice((id, on) => {
  clipOn = on
  native.play(++clip, id)
  return () => {
    clip++
    native.stopClip()
  }
}, doc.lines)
let caption: Caption | null = null
voice.onCaption((c) => {
  caption = c
  emit({ type: 'caption', caption })
})

// --- ride: one at a time; it outlives the web view
let session: RideSession | null = null
let sent = 0 // samples the UI has been sent

function update(from: number): RideUpdate {
  const { samples, ...view } = session!.view()
  sent = samples.length
  return { view, from, samples: samples.slice(from) }
}
const info = (): RideInfo => {
  const { mode, workoutId, maxHr, ftp } = session!
  return { mode, workoutId, maxHr, ftp, ...update(0) }
}
const active = () => !!session && !['ready', 'finished'].includes(session.view().state)

function closeRide() {
  session?.dispose()
  session = null
  native.keepAwake(false)
  native.overlay(null)
}

async function open(mode: RideMode, workoutId: number | null) {
  // The web view was reloaded mid-ride: pick up where it was
  if (active() && session!.mode === mode && session!.workoutId === workoutId) return info()
  closeRide()
  const s = await openRide({
    devices, api: asyncApi, voice, beep: (f, ms) => native.beep(f, ms), mode, workoutId, tickMs: native.tickMs || undefined
  })
  session = s
  const glance = createGlance(s.maxHr)
  s.subscribe((v) => {
    if (session !== s) return
    native.keepAwake(active())
    native.overlay(active() && settings.get('overlay') !== '0' ? JSON.stringify(glance(v)) : null)
    emit({ type: 'ride', update: update(sent) })
  })
  return info()
}

const ride = () => {
  if (!session) throw new Error('No ride is open')
  return session
}

const methods: Record<string, Fn> = {
  'devices.pair': devices.pair,
  'devices.choose': devices.choose,
  'devices.forget': devices.forget,
  'devices.sync': emitStatus,
  'voice.say': voice.say,
  'voice.stop': voice.stop,
  'voice.setEnabled': voice.setEnabled,
  'ride.open': open,
  'ride.current': () => (active() ? { mode: session!.mode, workoutId: session!.workoutId } : null),
  'ride.sync': () => (session ? update(0) : null),
  'ride.start': (o) => ride().start(o ?? undefined),
  'ride.pause': () => ride().pause(),
  'ride.resume': () => ride().resume(),
  'ride.end': () => ride().end(),
  'ride.discard': () => ride().discard(),
  'ride.shift': (w) => ride().shift(w),
  'ride.skipWarmup': () => ride().skipWarmup(),
  'ride.rampDone': () => ride().rampDone(),
  'ride.dispose': closeRide,
  'rides.exportFit': (id: number, { x, y }: { x: number; y: number }) => {
    const data = store.rides.get(id)
    if (!data) throw new Error('Ride not found')
    const { name, bytes } = rideToFit(data.ride, data.samples)
    const error = native.share(name, toHex(bytes), x, y)
    if (error) throw new Error(error)
    return true
  }
}
for (const [g, fns] of Object.entries(groups)) for (const [name, fn] of Object.entries(fns)) methods[`${g}.${name}`] = fn

/** Called by Swift. */
const paincave = {
  call(id: number, method: string, args: string) {
    Promise.resolve()
      .then(() => {
        const fn = methods[method]
        if (!fn) throw new Error(`Unknown method ${method}`)
        return fn(...JSON.parse(args))
      })
      .then(
        (r) => native.reply(id, JSON.stringify(r ?? null), null),
        (e) => native.reply(id, null, e instanceof Error ? e.message : String(e))
      )
  },
  ble: (event: string) => ble.handle(JSON.parse(event) as BleEvent),
  clip(id: number, what: 'playing' | 'ended') {
    if (id === clip) clipOn?.[what]()
  },
  /** The UI is back on screen: events were dropped meanwhile. */
  visible() {
    emitStatus()
    emit({ type: 'caption', caption })
    if (session) emit({ type: 'ride', update: update(0) })
  }
}
export type PainCaveCore = typeof paincave
Object.assign(globalThis, { paincave })

devices.connectStored().catch((e) => console.error('connectStored', e))
