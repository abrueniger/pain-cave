// What a small PainCave window shows (iPad Slide Over on top of a video): the numbers that matter, no controls.
import { useEffect, useState } from 'react'
import type { RideView } from '../../../core/engine'
import { createGlance } from '../../../core/glance'
import './mini.css'

const MINI = '(max-width: 599px)'

export function useMini() {
  const [mini, setMini] = useState(() => matchMedia(MINI).matches)
  useEffect(() => {
    const m = matchMedia(MINI)
    const on = () => setMini(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return mini
}

/** Covers the screens (they stay mounted) while the window is too small for them. */
export function MiniIdle() {
  return (
    <div className="mini mini-note">
      <strong>PainCave</strong>
      <span>Make the window larger to pick a ride.</span>
    </div>
  )
}

export function MiniRide({ view, maxHr }: { view: RideView; maxHr: number }) {
  const [glance] = useState(() => createGlance(maxHr))
  if (view.state === 'finished') return <div className="mini mini-note"><strong>Ride done</strong><span>Make the window larger for the summary.</span></div>
  const g = glance(view)
  const note = view.state === 'ready' ? { text: 'Make the window larger to start', tone: '' } : g.note
  return (
    <main className="mini">
      <section className={`mini-main z${g.zone}${g.off ? ' off' : ''}`}>
        <span className="num">{g.off && <span className="arrow">{g.off === 'low' ? '↓' : '↑'}</span>}{g.watts ?? '—'}</span>
        <span className="unit">W</span>
      </section>
      {note
        ? <footer className={`mini-foot ${note.tone}`}>{note.text}</footer>
        : (
            <footer className="mini-foot">
              <span className={g.hrStale ? 'stale' : ''}>{g.hr ?? '—'} bpm</span>
              <span>{g.timeLabel} {g.time}</span>
            </footer>
          )}
    </main>
  )
}
