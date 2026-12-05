// Subtitle for the coach voice: shows the line being spoken, on every screen.
import { useEffect, useState } from 'react'
import { captionParts } from '../engine/captions'
import { onCaption, type Caption } from '../voice'

export function VoiceCaption() {
  const [c, setC] = useState<Caption | null>(null)
  useEffect(() => onCaption(setC), [])
  if (!c) return null
  return (
    <div className="voice-caption" key={c.seq} role="status" aria-live="polite">
      <span className="vc-mark" aria-hidden="true" />
      <span className="vc-text">{captionParts(c.text).map((p, i) => (p.em ? <b key={i}>{p.text}</b> : <span key={i}>{p.text}</span>))}</span>
    </div>
  )
}
