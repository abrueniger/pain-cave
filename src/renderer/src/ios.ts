// The UI's side of the iOS app: api, devices, voice and ride as proxies to the native core (src/ios/core.ts).
// null everywhere else.
import { createEmitter } from '../../core/devices/emitter'
import type { DeviceManager } from '../../core/devices/types'
import type { RideView } from '../../core/engine'
import type { RideSession } from '../../core/session'
import type { Caption, Voice } from '../../core/voice'
import type { RideInfo, RideUpdate, UiEvent } from '../../ios/messages'
import type { Api, BluetoothCandidate, RideMode } from '../../shared/types'
import { importZwoFiles } from './importZwo'

type Port = { postMessage(m: { method: string; args: string }): Promise<string> }

/** Appends the new samples; null when some are missing (the UI was asleep). */
export function mergeUpdate(old: RideView | null, u: RideUpdate): RideView | null {
  const have = old?.samples ?? []
  if (u.from > have.length) return null
  return { ...u.view, samples: u.from === have.length ? have.concat(u.samples) : have.slice(0, u.from).concat(u.samples) }
}

function createClient(port: Port) {
  const call = async <T>(method: string, ...args: unknown[]): Promise<T> =>
    JSON.parse(await port.postMessage({ method, args: JSON.stringify(args) }))
  const send = (method: string, ...args: unknown[]) => void call(method, ...args).catch((e) => console.error(method, e))
  const group = (name: string, methods: string[]) =>
    Object.fromEntries(methods.map((m) => [m, (...a: unknown[]) => call(`${name}.${m}`, ...a)])) as any

  const ev = createEmitter()
  const candidateSubs = new Set<(l: BluetoothCandidate[]) => void>()
  const captionSubs = new Set<(c: Caption | null) => void>()
  let caption: Caption | null = null
  let view: RideView | null = null
  const viewSubs = new Set<(v: RideView) => void>()
  const setView = (v: RideView) => {
    view = v
    viewSubs.forEach((cb) => cb(v))
  }

  const onEvent = (e: UiEvent) => {
    if (e.type === 'status') ev.setStatus(e.kind, e.status, e.name)
    else if (e.type === 'candidates') candidateSubs.forEach((cb) => cb(e.list))
    else if (e.type === 'caption') {
      caption = e.caption
      captionSubs.forEach((cb) => cb(caption))
    } else if (view) {
      const next = mergeUpdate(view, e.update)
      if (next) setView(next)
      else {
        call<RideUpdate | null>('ride.sync')
          .then((u) => u && view && setView({ ...u.view, samples: u.samples }))
          .catch((err) => console.error('ride.sync', err))
      }
    }
  }
  Object.assign(window, { __paincaveEvent: onEvent })

  const api: Api = {
    workouts: {
      ...group('workouts', ['list', 'get', 'save', 'delete']),
      importZwo: () => importZwoFiles((w) => call('workouts.save', w))
    },
    rides: group('rides', ['start', 'appendSamples', 'finish', 'list', 'get', 'delete', 'exportFit']),
    stats: group('stats', ['overview', 'prs']),
    achievements: group('achievements', ['overview', 'gains']),
    settings: group('settings', ['get', 'set']),
    bluetooth: {
      onCandidates(cb) {
        candidateSubs.add(cb)
        return () => void candidateSubs.delete(cb)
      },
      select() {},
      async runWithGesture() {}
    },
    fakeDevices: false,
    platform: 'ios'
  }

  const devices: DeviceManager = {
    status: ev.status,
    on: ev.on,
    pair: (kind) => call('devices.pair', kind),
    choose: (id) => send('devices.choose', id),
    connectStored: () => call('devices.sync'), // the core connects by itself; just ask for the state
    forget: (kind) => call('devices.forget', kind),
    async setTargetPower() {}, // only the ride in the core talks to the trainer
    async release() {}
  }

  const voice: Voice = {
    say: (cues) => send('voice.say', cues),
    stop: () => send('voice.stop'),
    setEnabled: (on) => send('voice.setEnabled', on),
    onCaption(cb) {
      captionSubs.add(cb)
      cb(caption)
      return () => void captionSubs.delete(cb)
    }
  }

  async function openRide(mode: RideMode, workoutId: number | null): Promise<RideSession> {
    const { maxHr, ftp, ...u } = await call<RideInfo>('ride.open', mode, workoutId)
    view = { ...u.view, samples: u.samples }
    return {
      mode, workoutId, maxHr, ftp,
      view: () => view!,
      subscribe(cb) {
        viewSubs.add(cb)
        return () => void viewSubs.delete(cb)
      },
      start: (o) => call('ride.start', o),
      pause: () => send('ride.pause'),
      resume: () => send('ride.resume'),
      end: () => call('ride.end'),
      discard: () => call('ride.discard'),
      shift: (w) => send('ride.shift', w),
      skipWarmup: () => send('ride.skipWarmup'),
      rampDone: () => send('ride.rampDone'),
      dispose() {
        viewSubs.clear()
        view = null
        send('ride.dispose')
      }
    }
  }

  return {
    api, devices, voice, openRide,
    /** A ride that kept going while the UI was reloaded. */
    currentRide: () => call<{ mode: RideMode; workoutId: number | null } | null>('ride.current')
  }
}

const port = typeof window === 'undefined'
  ? undefined
  : (window as { webkit?: { messageHandlers?: { core?: Port } } }).webkit?.messageHandlers?.core

export const ios = port ? createClient(port) : null
