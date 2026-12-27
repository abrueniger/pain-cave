// Ride summary / ride detail page body: header, stats row, full-ride chart.
import { useEffect, useState, type ReactNode } from 'react'
import './ride.css'
import type { RideGains, RideSummary, Sample } from '../../../shared/types'
import { api } from '../api'
import { workoutDurationS } from '../../../core/engine'
import { formatDuration } from '../format'
import { EarnedStrip } from './Earned'
import { RideChart } from './RideChart'
import { IconShare, IconTrash } from './icons'
import { RampResultCard } from './RampResultCard'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')
/** "Sat 26 Sep" */
export const dayLabel = (d: Date) => `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`
/** "09:30" */
export const timeLabel = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
/** "September 2026" */
export const monthLabel = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`

/** 5 -> "5 s", 300 -> "5 min" */
export const bestLabel = (s: number) => (s < 60 ? `${s} s` : `${s / 60} min`)

/** Crashed (never finished) or ended before the last block. */
export const isIncomplete = (r: RideSummary) =>
  r.endedAt == null || (r.mode === 'ramp' ? r.ramp?.ftp == null : r.blocks != null && r.durationS < workoutDurationS(r.blocks))

export const IconCheck = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
)

/** Danger button that asks inline before acting (no modal). */
export function ConfirmButton({ label, question, confirmLabel, onConfirm }: {
  label: string
  question: string
  confirmLabel: string
  onConfirm: () => void
}) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <button className="danger lg" onClick={() => setAsking(true)}><IconTrash />{label}</button>
  return (
    <span className="confirm-inline">
      <span>{question}</span>
      <button className="ghost lg" onClick={() => setAsking(false)}>Cancel</button>
      <button className="danger-solid lg" onClick={onConfirm}>{confirmLabel}</button>
    </span>
  )
}

/** Hands the ride over as a FIT file; then says how it gets to Strava. */
function useFitExport(ride: RideSummary, samples: Sample[]) {
  const ios = api.platform === 'ios'
  const [state, setState] = useState<'idle' | 'busy' | 'done' | { error: string }>('idle')
  const run = async (button: HTMLElement) => {
    const { left, width, bottom } = button.getBoundingClientRect()
    setState('busy')
    try {
      setState((await api.rides.exportFit(ride.id, { x: left + width / 2, y: bottom })) ? 'done' : 'idle')
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : String(e) })
    }
  }
  const link = <a href="https://www.strava.com/upload/select" target="_blank" rel="noreferrer">strava.com</a>
  return {
    button: (
      <button className="lg fit-btn" disabled={!samples.length || state === 'busy'} onClick={(e) => run(e.currentTarget)}>
        <IconShare />{ios ? 'Share FIT' : 'Export FIT'}
      </button>
    ),
    note: state === 'done'
      ? <p className="fit-note" role="status">{ios ? <>Strava not in the list? Save the file to Files, then upload it on {link}.</> : <>FIT file saved. Upload it on {link}.</>}</p>
      : typeof state === 'object'
        ? <p className="fit-note error-text" role="alert">Could not export the ride: {state.error}</p>
        : null
  }
}

const Stat = ({ label, value, unit }: { label: string; value: number | string | null; unit?: string }) => (
  <div>
    <span className="label">{label}</span>
    {value == null
      ? <span className="num muted">—</span>
      : <span><span className="num">{typeof value === 'number' ? Math.round(value) : value}</span>{unit && <span className="unit">{unit}</span>}</span>}
  </div>
)

export interface RideReportProps {
  ride: RideSummary
  samples: Sample[]
  eyebrow: ReactNode // "RIDE SUMMARY" label or "‹ History" link
  actions: ReactNode // buttons rendered by the caller
  summary?: boolean // post-ride summary: the earned strip shows level, next up and level-up
}

export function RideReport({ ride, samples, eyebrow, actions, summary = false }: RideReportProps) {
  const incomplete = isIncomplete(ride)
  const [gains, setGains] = useState<RideGains | null>(null)
  useEffect(() => {
    api.achievements.gains(ride.id).then(setGains, () => setGains(null))
  }, [ride.id])
  const fit = useFitExport(ride, samples)
  const start = new Date(ride.startedAt)
  const end = ride.endedAt ? new Date(ride.endedAt) : new Date(start.getTime() + ride.durationS * 1000)
  const kind = ride.mode === 'ramp' ? 'ramp test' : !ride.blocks ? 'free ride' : incomplete ? `planned ${formatDuration(workoutDurationS(ride.blocks))}` : 'planned workout'
  return (
    <main className="page report">
      <header className="report-head">
        <div>
          {eyebrow}
          <div className="report-title">
            <h1>{ride.mode === 'free' ? 'Free ride' : (ride.workoutName ?? 'Planned workout')}</h1>
            <span className={`badge ${incomplete ? 'warn' : 'ok'}`}>{incomplete ? 'Incomplete' : 'Completed'}</span>
          </div>
          <div className="report-meta">
            {dayLabel(start)} {start.getFullYear()} · {timeLabel(start)}–{timeLabel(end)} · {kind}
          </div>
        </div>
        <div className="report-actions">{fit.button}{actions}</div>
      </header>
      {fit.note}
      {gains && <EarnedStrip gains={gains} level={summary} />}
      {ride.ramp && <RampResultCard result={ride.ramp} canApply={summary} />}
      <section className="card report-stats">
        <Stat label="Duration" value={formatDuration(ride.durationS)} />
        <Stat label="Avg power" value={ride.avgPower} unit="W" />
        <Stat label="Max power" value={ride.maxPower} unit="W" />
        <Stat label="Avg HR" value={ride.avgHr} unit="bpm" />
        <Stat label="Max HR" value={ride.maxHr} unit="bpm" />
        <Stat label="Avg cadence" value={ride.avgCadence} unit="rpm" />
        <Stat label="Energy" value={ride.kj} unit="kJ" />
      </section>
      <section className="card chart-card">
        <RideChart
          blocks={ride.blocks}
          samples={samples}
          height="fill"
          endS={incomplete && ride.blocks && ride.mode !== 'ramp' ? ride.durationS : undefined}
        />
      </section>
    </main>
  )
}
