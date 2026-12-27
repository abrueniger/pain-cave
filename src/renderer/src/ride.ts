// Opens a ride on this platform: in the renderer on the desktop, in the native core on iOS.
import { openRide as openLocal, type RideSession } from '../../core/session'
import type { RideMode } from '../../shared/types'
import { api } from './api'
import { beep } from './components/beep'
import { devices } from './devices'
import { ios } from './ios'
import { voice } from './voice'

/** ?tick=100 in the fake-device mode fast-forwards a ride (1 s of ride time every 100 ms) for testing. */
const tickMs = () => {
  const t = Number(new URLSearchParams(location.search).get('tick'))
  return api.fakeDevices && t >= 20 ? t : undefined
}

export const openRide = (mode: RideMode, workoutId: number | null): Promise<RideSession> =>
  ios ? ios.openRide(mode, workoutId) : openLocal({ devices, api, voice, beep, mode, workoutId, tickMs: tickMs() })
