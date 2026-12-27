// A ride as the app runs it: the engine plus everything that has to keep going without a visible screen
// (coach voice, block-change beeps). Desktop runs it in the renderer, iOS in the native core.
import { DEFAULT_FTP, DEFAULT_MAX_HR, type Api, type RideMode } from '../shared/types'
import type { DeviceManager } from './devices/types'
import { createCoach, type CoachHistory } from './engine/coach'
import { createRideController, type RideController, type RideView } from './engine'
import type { Voice } from './voice'

export interface RideSession extends RideController {
  mode: RideMode
  workoutId: number | null
  maxHr: number
  ftp: number
}

/** What a ride needs from the store. */
export type RideApi = Pick<Api, 'workouts' | 'rides' | 'settings'>
export type Beep = (freq: number, ms: number) => void

/** Peaks of earlier ramp tests, for the coach's "further than last time" / "new record" moments. */
async function rampHistory(api: RideApi): Promise<CoachHistory> {
  const peaks = (await api.rides.list()).filter((r) => r.mode === 'ramp' && r.ramp).map((r) => r.ramp!.peakW) // newest first
  return { lastPeakW: peaks[0] ?? null, bestPeakW: peaks.length ? Math.max(...peaks) : null }
}

/** Short beeps 3-2-1 before the next block, a high one when it starts. */
export function createBlockCue(beep: Beep) {
  let key = ''
  let index = -1
  return (view: RideView) => {
    const b = view.state === 'running' ? view.block : null
    if (!b) return
    if (index !== -1 && b.index !== index) beep(1320, 260)
    index = b.index
    const k = `${b.index}:${b.remainingS}`
    if (b.next && b.remainingS <= 3 && key !== k) beep(880, 120)
    key = k
  }
}

export async function openRide(o: {
  devices: DeviceManager
  api: RideApi
  voice: Voice
  beep: Beep
  mode: RideMode
  workoutId: number | null
  tickMs?: number
}): Promise<RideSession> {
  const { api, voice, mode, workoutId } = o
  const maxHr = Number(await api.settings.get('maxHr')) || DEFAULT_MAX_HR
  const ftp = Number(await api.settings.get('ftp')) || DEFAULT_FTP
  const workout = mode === 'planned' && workoutId != null ? await api.workouts.get(workoutId) : null
  if (mode === 'planned' && !workout) throw new Error('Workout not found')
  let coach: ReturnType<typeof createCoach> | null = null
  if (mode === 'ramp') {
    voice.setEnabled((await api.settings.get('voiceCoach')) !== '0')
    coach = createCoach(await rampHistory(api))
  }
  const ctrl = createRideController({ devices: o.devices, api, mode, workout, maxHr, ftp, tickMs: o.tickMs })
  const cue = createBlockCue(o.beep)
  ctrl.subscribe((v) => {
    if (coach) voice.say(coach(v))
    cue(v)
  })
  return {
    ...ctrl,
    mode,
    workoutId,
    maxHr,
    ftp,
    async discard() {
      voice.stop()
      await ctrl.discard()
    },
    dispose() {
      if (ctrl.view().state !== 'finished') voice.stop() // left mid-ride; after the finish the last words may play out
      ctrl.dispose()
    }
  }
}
