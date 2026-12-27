import { expect, it } from 'vitest'
import type { RideView } from './engine'
import { createGlance } from './glance'

const view = (v: Partial<RideView> = {}) =>
  ({ state: 'running', power3s: 151.6, hr: 140, target: 150, elapsedS: 75, block: null, ramp: null, ...v }) as unknown as RideView

/** Feeds one view per second and returns what is shown after each. */
function ride() {
  let t = 0
  const glance = createGlance(175, () => t)
  return (seconds: number, v: Partial<RideView> = {}) =>
    Array.from({ length: seconds }, () => {
      t += 1000
      return glance(view(v))
    })
}

it('shows the steady target while the rider holds it', () => {
  const s = ride()
  const watts = [143, 158, 149, 160, 141].flatMap((power3s) => s(3, { power3s })).map((g) => g.watts)
  expect(new Set(watts)).toEqual(new Set([150]))
})

it('shows the real power only after some seconds off target, and the target again once back', () => {
  const s = ride()
  s(3)
  expect(s(5, { power3s: 120 }).at(-1)).toMatchObject({ watts: 150, off: null })
  expect(s(1, { power3s: 120 })[0]).toMatchObject({ watts: 120, off: 'low' })
  expect(s(3).at(-1)).toMatchObject({ watts: 150, off: null })
  expect(s(6, { power3s: 200 }).at(-1)).toMatchObject({ watts: 200, off: 'high' })
})

it('ignores a short spike and follows a new target at once', () => {
  const s = ride()
  s(4, { power3s: 220 })
  s(1)
  expect(s(4, { power3s: 220 }).at(-1)).toMatchObject({ watts: 150, off: null })
  expect(s(1, { target: 220, power3s: 180 })[0].watts).toBe(220)
})

it('has no watts while the trainer stays silent', () => {
  const s = ride()
  s(2)
  expect(s(6, { power3s: null }).at(-1)).toMatchObject({ watts: null, off: null })
})

it('changes the heart rate every 5 s at most and keeps the last one while the strap is silent', () => {
  const s = ride()
  const shown = [140, 141, 142, 143, 144, 145].map((hr) => s(1, { hr })[0].hr)
  expect(shown).toEqual([140, 140, 140, 140, 140, 145])
  expect(s(1, { hr: null })[0]).toMatchObject({ hr: 145, hrStale: true, zone: 4 })
  expect(ride()(1, { hr: null })[0]).toMatchObject({ hr: null, zone: 0 })
})

it('counts seconds only at the end of a block', () => {
  const s = ride()
  const left = (remainingS: number) => s(1, { block: { remainingS } as RideView['block'] })[0].time
  expect([754, 61, 60, 45, 11, 10, 3].map(left)).toEqual(['13 min', '2 min', '60 s', '50 s', '20 s', '10 s', '3 s'])
  expect([59, 754, 3900].map((elapsedS) => s(1, { elapsedS })[0].time)).toEqual(['0 min', '12 min', '1:05 h'])
})

it('says when the ride pauses', () => {
  expect(ride()(1, { state: 'autoPaused' })[0].note).toEqual({ text: 'Paused – start pedaling', tone: 'warn' })
})
