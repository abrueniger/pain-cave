import { expect, it } from 'vitest'
import type { RideView } from './engine'
import { createBlockCue } from './session'

it('beeps 3-2-1 before a block change and once when it starts', () => {
  const beeps: number[] = []
  const cue = createBlockCue((f) => beeps.push(f))
  const at = (index: number, remainingS: number, next: unknown = {}) =>
    cue({ state: 'running', block: { index, remainingS, next } } as unknown as RideView)
  at(0, 4)
  at(0, 3)
  at(0, 3) // the view is emitted more than once a second
  at(0, 2)
  at(0, 1)
  at(1, 3, null) // last block: nothing to announce
  expect(beeps).toEqual([880, 880, 880, 1320])
})
