// The coach voice of this platform. Module-level so the last words of a ride (cool-down done) still play
// when the screen switches to the summary.
import doc from '../../../tools/voice/lines.json'
import { createVoice, type PlayClip, type Voice } from '../../core/voice'
import { ios } from './ios'

const play: PlayClip = (id, on) => {
  const a = new Audio(`./voice/${id}.ogg`)
  const failed = (e: unknown) => {
    console.warn('voice clip failed', id, e)
    on.ended()
  }
  a.addEventListener('playing', on.playing)
  a.addEventListener('ended', on.ended)
  a.addEventListener('error', failed)
  a.play().catch(failed)
  return () => a.pause()
}

export const voice: Voice = ios?.voice ?? createVoice(play, doc.lines)
export type { Caption } from '../../core/voice'
