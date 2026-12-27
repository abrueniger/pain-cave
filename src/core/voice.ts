// Coach voice queue: one clip after another, urgent ones cut in, stale ones are dropped.
// Playing the audio is the platform's job (HTML audio on the desktop, AVAudioPlayer on iOS).
import type { Cue } from './engine/coach'

/** Starts a clip and returns a function that stops it (without calling ended). */
export type PlayClip = (id: string, on: { playing(): void; ended(): void }) => () => void

/** The line being spoken (raw text with delivery tags, see engine/captions); seq changes per clip. */
export interface Caption { id: string; text: string; seq: number }

export interface Voice {
  say(cues: Cue[]): void
  stop(): void
  setEnabled(on: boolean): void
  onCaption(cb: (c: Caption | null) => void): () => void
}

const CAPTION_LINGER_MS = 1200 // keep the text up a moment after the clip ends

export function createVoice(play: PlayClip, lines: Record<string, string>): Voice {
  let enabled = true
  let stopCurrent: (() => void) | null = null
  let clip = 0 // guards against late callbacks of a stopped clip
  let caption: Caption | null = null
  let seq = 0
  let clearTimer: ReturnType<typeof setTimeout> | undefined
  const subs = new Set<(c: Caption | null) => void>()
  const queue: { cue: Cue; at: number }[] = []

  const setCaption = (c: Caption | null) => {
    clearTimeout(clearTimer)
    if (caption === c) return
    caption = c
    subs.forEach((cb) => cb(c))
  }

  function playNext() {
    if (stopCurrent) return
    const now = Date.now()
    let next = queue.shift()
    while (next && next.cue.maxDelayS != null && now - next.at > next.cue.maxDelayS * 1000) next = queue.shift()
    if (!next) return
    const { id } = next.cue
    const me = ++clip
    stopCurrent = () => {}
    const stopClip = play(id, {
      playing() {
        if (me === clip && lines[id]) setCaption({ id, text: lines[id], seq: ++seq })
      },
      ended() {
        if (me !== clip) return
        clip++
        stopCurrent = null
        clearTimeout(clearTimer)
        clearTimer = setTimeout(() => setCaption(null), CAPTION_LINGER_MS)
        playNext()
      }
    })
    if (me === clip) stopCurrent = stopClip
  }

  const stop = () => {
    queue.length = 0
    clip++
    stopCurrent?.()
    stopCurrent = null
    setCaption(null)
  }

  return {
    say(cues) {
      if (!enabled || !cues.length) return
      if (cues.some((c) => c.urgent)) stop()
      const at = Date.now()
      for (const cue of cues) queue.push({ cue, at })
      playNext()
    },
    stop,
    setEnabled(on) {
      enabled = on
      if (!on) stop()
    },
    onCaption(cb) {
      subs.add(cb)
      cb(caption)
      return () => void subs.delete(cb)
    }
  }
}
