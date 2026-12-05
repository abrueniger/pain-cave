// Ramp test outcome: FTP estimate (75 % of the best minute) with the option to adopt it.
import { useState } from 'react'
import type { RampResult } from '../../../shared/types'
import { setFtp, useFtp } from '../ftp'
import { IconCheck } from './RideReport'

export function RampResultCard({ result, live = false, canApply = true }: { result: RampResult; live?: boolean; canApply?: boolean }) {
  const ftp = useFtp()
  const [applied, setApplied] = useState(false)
  const est = result.ftp
  const diff = est == null ? 0 : est - ftp
  return (
    <section className={`card ramp-result${live ? ' live' : ''}`}>
      <div className="rr-main">
        <span className="label">{live ? 'Ramp done · cool down' : 'Ramp test result'}</span>
        {est != null
          ? (
              <span className="rr-ftp">
                <span className="num">{est}</span><span className="unit">W</span>
                <span className="rr-what">FTP estimate</span>
              </span>
            )
          : <strong className="rr-short">Too short for an FTP estimate — ride at least 3 steps.</strong>}
      </div>
      <div className="rr-facts">
        <span><span className="label">Best minute</span><span className="num">{result.best1minW ?? '—'}</span>{result.best1minW != null && <span className="unit">W</span>}</span>
        <span><span className="label">Last step</span><span className="num">{result.peakW}</span><span className="unit">W</span></span>
        <span><span className="label">Steps</span><span className="num">{result.steps}</span></span>
      </div>
      {est != null && canApply && (
        <div className="rr-apply">
          {applied || diff === 0
            ? <span className="rr-done"><IconCheck />Your FTP is {ftp} W</span>
            : (
                <>
                  <span className="small muted">Current FTP {ftp} W ({diff > 0 ? '+' : '−'}{Math.abs(diff)} W)</span>
                  <button className="primary lg" onClick={() => setFtp(est).then(() => setApplied(true))}>Set FTP to {est} W</button>
                </>
              )}
        </div>
      )}
    </section>
  )
}
