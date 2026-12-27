import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVoice, type PlayClip } from './voice'

describe('voice queue', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  function setup() {
    const played: { id: string; on: Parameters<PlayClip>[1]; stopped: boolean }[] = []
    const voice = createVoice((id, on) => {
      const c = { id, on, stopped: false }
      played.push(c)
      return () => void (c.stopped = true)
    }, { a: 'Line A', b: 'Line B', c: 'Line C' })
    const captions: (string | null)[] = []
    voice.onCaption((c) => captions.push(c?.text ?? null))
    return { voice, played, captions }
  }

  it('plays clips one after another with captions', () => {
    const { voice, played, captions } = setup()
    voice.say([{ id: 'a' }, { id: 'b' }])
    expect(played.map((p) => p.id)).toEqual(['a'])
    played[0].on.playing()
    played[0].on.ended()
    expect(played.map((p) => p.id)).toEqual(['a', 'b'])
    played[1].on.playing()
    played[1].on.ended()
    vi.advanceTimersByTime(2000)
    expect(captions).toEqual([null, 'Line A', 'Line B', null])
  })

  it('urgent cuts in, a late end of the cut clip is ignored, stale cues are dropped', () => {
    const { voice, played } = setup()
    voice.say([{ id: 'a' }, { id: 'b' }])
    voice.say([{ id: 'c', urgent: true }])
    expect(played.map((p) => [p.id, p.stopped])).toEqual([['a', true], ['c', false]])
    played[0].on.ended()
    voice.say([{ id: 'b', maxDelayS: 2 }])
    expect(played).toHaveLength(2)
    vi.advanceTimersByTime(3000)
    played[1].on.ended()
    expect(played).toHaveLength(2)
    voice.setEnabled(false)
    voice.say([{ id: 'a' }])
    expect(played).toHaveLength(2)
  })
})
