// Plays the coach clips (public/voice/<id>.ogg) one after another. Module-level so the last words of a
// ride (cool-down done) still play when the screen switches to the summary.
import type { Cue } from './engine/coach'

let enabled = true
let current: HTMLAudioElement | null = null
const queue: { cue: Cue; at: number }[] = []

export const setVoiceEnabled = (on: boolean) => {
  enabled = on
  if (!on) stopVoice()
}

export function stopVoice() {
  queue.length = 0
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
  const a = new Audio(`./voice/${next.cue.id}.ogg`)
  current = a
  const done = () => {
    if (current !== a) return
    current = null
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
