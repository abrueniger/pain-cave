// What the Swift app provides to the core (ios/PainCave/Core.swift installs it as global `native`).
export interface Native {
  /** Runs one statement; params and result are JSON. Result: { rows, rowid } or { error }. */
  sql(sql: string, params: string): string
  dbPath: string
  fake: boolean // started with -fake: simulated devices
  tickMs: number // > 0 with -fake: fast-forwards rides
  log(level: string, message: string): void
  /** Answers a call from the UI. */
  reply(id: number, json: string | null, error: string | null): void
  /** Event for the UI; dropped while the UI is not running. */
  emit(json: string): void
  ble(command: string): void // JSON BleCommand
  play(clip: number, id: string): void // answers with paincave.clip(clip, 'playing' | 'ended')
  stopClip(): void
  beep(freq: number, ms: number): void
  keepAwake(on: boolean): void
  /** Opens the share sheet with a file (content as hex), pointing at x/y in the web view. Returns an error message or null. */
  share(name: string, hex: string, x: number, y: number): string | null
  /** Numbers for the floating overlay (JSON Glance, src/core/glance.ts); null: no ride, no overlay. */
  overlay(json: string | null): void
}

export type BleCommand =
  | { op: 'scan' }
  | { op: 'stopScan' }
  | { op: 'connect'; id: string } // stays pending until the device shows up
  | { op: 'disconnect'; id: string }
  | { op: 'service'; req: number; id: string; service: string }
  | { op: 'characteristic'; req: number; id: string; service: string; characteristic: string }
  | { op: 'subscribe'; req: number; id: string; service: string; characteristic: string }
  | { op: 'write'; req: number; id: string; service: string; characteristic: string; hex: string; response: boolean }

export type BleState = 'unknown' | 'on' | 'off' | 'unauthorized' | 'unsupported'

export type BleEvent =
  | { type: 'state'; state: BleState }
  | { type: 'found'; id: string; name: string; services: string[]; manufacturer: string } // manufacturer data as hex
  | { type: 'connected'; id: string }
  | { type: 'disconnected'; id: string; error: string } // also: could not connect
  | { type: 'value'; id: string; characteristic: string; hex: string }
  | { type: 'done'; req: number; error: string | null }
