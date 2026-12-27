// Messages between the native core (src/ios/core.ts) and the UI in the web view (src/renderer/src/ios.ts).
import type { DeviceKind, DeviceStatus } from '../core/devices/types'
import type { RideView } from '../core/engine'
import type { Caption } from '../core/voice'
import type { BluetoothCandidate, RideMode, Sample } from '../shared/types'

/** The ride view without its samples; only samples from index `from` on are sent. */
export interface RideUpdate {
  view: Omit<RideView, 'samples'>
  from: number
  samples: Sample[]
}

export interface RideInfo extends RideUpdate {
  mode: RideMode
  workoutId: number | null
  maxHr: number
  ftp: number
}

export type UiEvent =
  | { type: 'status'; kind: DeviceKind; status: DeviceStatus; name: string | null }
  | { type: 'candidates'; list: BluetoothCandidate[] }
  | { type: 'ride'; update: RideUpdate }
  | { type: 'caption'; caption: Caption | null }
