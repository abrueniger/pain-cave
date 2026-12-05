// Contract between the ride engine and the UI.
import type { Block, RampResult, RideMode, RideStats, Sample } from '../../../shared/types'
import type { RampPhase } from './rampTest'

export type RideState = 'ready' | 'running' | 'paused' | 'autoPaused' | 'finished'
export type HrZone = 0 | 1 | 2 | 3 | 4 | 5 // 0 = no data or below Z1
/** Output of resolveBlocks: absolute watts, intervals expanded. All a ride ever sees. */
export type ResolvedBlock = Exclude<Block, { type: 'intervals' }>

export interface BlockPosition {
  index: number
  count: number
  block: ResolvedBlock
  remainingS: number
  next: ResolvedBlock | null
}

/** Ramp test progress (mode 'ramp'). */
export interface RampView {
  phase: RampPhase
  riderFtp: number // FTP entered before the test: coaching reference only
  stepIndex: number | null // ramp only; 0 = first step (100 W)
  stepWatts: number | null
  nextWatts: number | null
  phaseLeftS: number | null // warm-up / step / cool-down seconds left
  canSkipWarmup: boolean
  failInS: number | null // "keep pedalling" countdown; null = fine
  result: RampResult | null // set when the ramp ended
}

/** Snapshot for the UI. A new object is emitted ~1 Hz and on every state/target change. */
export interface RideView {
  state: RideState
  mode: RideMode
  workoutName: string | null
  blocks: ResolvedBlock[] | null
  elapsedS: number // moving time
  target: number // effective ERG target (plan + offset, clamped) in W
  planTarget: number | null // planned: plan watts now without offset; free: null
  offset: number // planned: shift offset in W; free: always 0
  power3s: number | null
  cadence: number | null
  hr: number | null
  hrZone: HrZone
  block: BlockPosition | null // planned only
  totalRemainingS: number | null // planned only
  samples: Sample[] // everything recorded so far, for the chart
  stats: RideStats
  rideId: number | null
  ramp: RampView | null // ramp test only
}

export interface RideController {
  view(): RideView
  subscribe(cb: (v: RideView) => void): () => void
  start(opts?: { ftp?: number }): Promise<void> // creates the DB ride, sends the first target; ftp overrides the FTP stored with the ride
  pause(): void // manual pause; only resume() ends it
  resume(): void
  end(): Promise<void> // stops, flushes samples, writes stats (ride is saved)
  discard(): Promise<void> // after end(): deletes the ride again
  /** Change target by deltaW (free: target; planned: offset). Clamped to LIMITS. */
  shift(deltaW: number): void
  /** Ramp test: start the ramp now (after 2 min of warm-up). */
  skipWarmup(): void
  /** Ramp test: the rider is done — ends the ramp, computes the result, starts the cool-down. */
  rampDone(): void
  dispose(): void
}
