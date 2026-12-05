// Plays the coach clips (public/voice/<id>.ogg) one after another. Module-level so the last words of a
// ride (cool-down done) still play when the screen switches to the summary.
import doc from '../../../tools/voice/lines.json'
import type { Cue } from './engine/coach'

const LINES: Record<string, string> = doc.lines
const CAPTION_LINGER_MS = 1200 // keep the text up a moment after the clip ends

/** The line being spoken (raw text with delivery tags, see engine/captions); seq changes per clip. */
export interface Caption { id: string; text: string; seq: number }
let caption: Caption | null = null
let seq = 0
let clearTimer: ReturnType<typeof setTimeout> | undefined
const captionSubs = new Set<(c: Caption | null) => void>()
const setCaption = (c: Caption | null) => {
  clearTimeout(clearTimer)
  caption = c
  captionSubs.forEach((cb) => cb(c))
}
export function onCaption(cb: (c: Caption | null) => void) {
  captionSubs.add(cb)
  cb(caption)
  return () => void captionSubs.delete(cb)
}

let enabled = true
let current: HTMLAudioElement | null = null
const queue: { cue: Cue; at: number }[] = []

export const setVoiceEnabled = (on: boolean) => {
  enabled = on
  if (!on) stopVoice()
}

export function stopVoice() {
  queue.length = 0
  setCaption(null)
  if (current) {
    current.pause()
    current = null
  }
}

function playNext() {
  if (current) return
  const now = performance.now()
  let next = queue.shift()
  while (next && next.cue.maxDelayS != null && now - next.at > next.cue.maxDelayS * 1000) next = queue.shift()
  if (!next) return
  const { id } = next.cue
  const a = new Audio(`./voice/${id}.ogg`)
  current = a
  a.addEventListener('playing', () => {
    if (current === a && LINES[id]) setCaption({ id, text: LINES[id], seq: ++seq })
  })
  const done = () => {
    if (current !== a) return
    current = null
    clearTimeout(clearTimer)
    clearTimer = setTimeout(() => setCaption(null), CAPTION_LINGER_MS)
    playNext()
  }
  a.addEventListener('ended', done)
  a.addEventListener('error', () => {
    console.warn('voice clip failed', next!.cue.id)
    done()
  })
  a.play().catch((e) => {
    console.warn('voice play', next!.cue.id, e)
    done()
  })
}

export function say(cues: Cue[]) {
  if (!enabled || !cues.length) return
  if (cues.some((c) => c.urgent)) stopVoice()
  const at = performance.now()
  for (const cue of cues) queue.push({ cue, at })
  playNext()
}
