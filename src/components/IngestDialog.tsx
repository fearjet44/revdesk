import { useId, useRef, useState } from 'react'
import { api, encodeLetterFile } from '../api.ts'
import type { IngestApplyResult, IngestImportReport, IngestPreview } from '../types.ts'

const ACCEPT =
  '.pdf,.txt,.docx,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const EXISTS_NOTE = 'is already in this library'
const GAPS_NOTE = 'Text would be lost'

function fmtPct(n: number | null): string {
  return n === null ? '—' : `${(Math.floor(n * 1000) / 10).toFixed(1)}%`
}

function isDocxName(name: string): boolean {
  return name.toLowerCase().endsWith('.docx')
}

export function IngestDialog({
  brand = 'Revdesk',
  onClose,
  onDone,
}: {
  brand?: string
  onClose: () => void
  onDone: () => Promise<void>
}) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<IngestPreview | null>(null)
  const [result, setResult] = useState<IngestApplyResult | null>(null)
  const [busy, setBusy] = useState<'inspect' | 'ingest' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [practice, setPractice] = useState(false)
  const [replace, setReplace] = useState(false)
  const [exists, setExists] = useState(false)
  const [gaps, setGaps] = useState(false)
  const [acceptGaps, setAcceptGaps] = useState(false)

  const name = file?.name ?? ''
  const isDocx = isDocxName(name)
  const report = preview?.report ?? null
  const gateFailed = Boolean((report && !report.passed) || gaps)
  const writeBlockedByGate = Boolean(report && !report.passed && !acceptGaps)

  async function inspect() {
    if (!file) return
    setBusy('inspect')
    setError(null)
    setResult(null)
    setExists(false)
    setGaps(false)
    setAcceptGaps(false)
    try {
      const content = await encodeLetterFile(file)
      setPreview(await api.classifyIngest({ filename: file.name, content }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not inspect the book.')
      setPreview(null)
    } finally {
      setBusy(null)
    }
  }

  async function ingest() {
    if (!file) return
    setBusy('ingest')
    setError(null)
    setExists(false)
    setGaps(false)
    try {
      const content = await encodeLetterFile(file)
      const written = await api.ingestBook({
        filename: file.name,
        content,
        bodies: practice && !isDocx ? 'practice' : 'source',
        replace,
        accept_gaps: acceptGaps,
      })
      setResult(written)
      await onDone()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not bring the book onto the desk.'
      setExists(message.includes(EXISTS_NOTE))
      setGaps(message.includes(GAPS_NOTE))
      setError(message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="modal-back" role="presentation" onClick={onClose}>
      <div className="modal ingest-modal" role="dialog" aria-labelledby="ingest-title" onClick={(event) => event.stopPropagation()}>
        <div id="ingest-title" className="panel-hd">INGEST A BOOK</div>
        <div className="modal-body">
          <p className="modal-note">
            Choose a Word file, PDF, or text export. {brand} inspects the section map, word coverage,
            and LEP before writing to the library.
            {practice && !isDocx ? ' A practice copy keeps the section map and fills placeholder text instead.' : ''}
          </p>
          <div className={`field ${!file && error ? 'invalid' : ''}`}>
            <label htmlFor={inputId}>Source book</label>
            <div className="file-pick">
              <input
                ref={inputRef}
                id={inputId}
                type="file"
                accept={ACCEPT}
                disabled={busy !== null}
                onChange={(event) => {
                  const picked = event.target.files?.[0] ?? null
                  setFile(picked)
                  if (picked && isDocxName(picked.name)) setPractice(false)
                  setPreview(null)
                  setResult(null)
                  setError(null)
                  setExists(false)
                  setReplace(false)
                  setGaps(false)
                  setAcceptGaps(false)
                }}
              />
              <button
                className="btn"
                type="button"
                disabled={busy !== null}
                onClick={() => inputRef.current?.click()}
              >
                Choose book
              </button>
              <span className={`file-pick-name ${name ? '' : 'empty'}`}>{name || 'No book chosen'}</span>
            </div>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={practice && !isDocx}
              disabled={busy !== null || isDocx}
              onChange={(event) => setPractice(event.target.checked)}
            />{' '}
            Practice copy (placeholder text, PDF / text only)
          </label>
          {error ? <div className="banner error">{error}</div> : null}
          {exists ? (
            <label className="check">
              <input
                type="checkbox"
                checked={replace}
                disabled={busy !== null}
                onChange={(event) => setReplace(event.target.checked)}
              />{' '}
              Replace the existing book
            </label>
          ) : null}
          {preview ? (
            <div className="ingest-preview">
              <p className="kicker">Book summary</p>
              <p className="ingest-meta">
                {preview.source.filename} · {preview.control_surface} · {preview.control_class_guess ?? preview.kind_guess}
                {preview.revision.label ? ` · ${preview.revision.label}` : ''}
                {preview.source.pages ? ` · ${preview.source.pages} pages` : ''}
              </p>
              {report ? <IngestReportPanel report={report} /> : null}
              {gateFailed || acceptGaps ? (
                <label className="check ingest-accept-gaps">
                  <input
                    type="checkbox"
                    checked={acceptGaps}
                    disabled={busy !== null}
                    onChange={(event) => setAcceptGaps(event.target.checked)}
                  />{' '}
                  Bring it in anyway (the gaps stay listed in the import report)
                </label>
              ) : null}
              <p className="modal-note">
                {preview.sections.length} leaves.
                {practice && !isDocx ? ' Bodies on the desk will be lorem, not the source text.' : ''}
              </p>
              <div className="ingest-leaves">
                {preview.sections.length === 0 ? <div className="empty">No sections found.</div> : null}
                {preview.sections.map((section, index) => (
                  <div key={`${section.kind}-${section.number ?? index}`} className="ingest-leaf">
                    <span className="mono">{section.number ?? section.kind}</span>
                    <span>{section.title}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {result ? (
            <div className="banner ok">
              {result.abbrev} · {result.title} · {result.sections} sections on the desk
              {result.matched_gold ? ' · known book map' : ''}
              {result.report
                ? ` · ${fmtPct(result.report.coverage.overall)} of the text came through${result.report.accepted_gaps ? ' (gaps accepted)' : ''}`
                : ''}
              .
            </div>
          ) : null}
        </div>
        <div className="modal-foot">
          <button className="btn ghost" type="button" onClick={onClose}>
            {result ? 'Close' : 'Cancel'}
          </button>
          {!preview && !result ? (
            <button className="btn primary" type="button" disabled={!file || busy !== null} onClick={() => void inspect()}>
              {busy === 'inspect' ? 'Inspecting…' : 'Inspect book'}
            </button>
          ) : null}
          {preview && !result ? (
            <button
              className="btn primary"
              type="button"
              disabled={busy !== null || writeBlockedByGate}
              onClick={() => void ingest()}
            >
              {busy === 'ingest' ? 'Writing…' : acceptGaps && gateFailed ? 'Bring it in anyway' : 'Bring onto the desk'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function IngestReportPanel({ report }: { report: IngestImportReport }) {
  const droppedTotal = report.dropped_lines.reduce((sum, row) => sum + row.count, 0)
  const lowLeaves = report.leaves
    .filter((leaf) => leaf.coverage !== null && leaf.coverage < report.gate.leaf)
    .sort((a, b) => (a.coverage ?? 1) - (b.coverage ?? 1))
  const worstLeaves = report.leaves
    .filter((leaf) => leaf.coverage !== null)
    .sort((a, b) => (a.coverage ?? 1) - (b.coverage ?? 1))
    .slice(0, 5)

  return (
    <div className="ingest-report">
      <div className={`banner ${report.passed ? 'ok' : 'error'}`}>
        <strong>{report.passed ? 'Completeness gate passed' : 'Completeness gate blocked'}</strong>
        {' · '}
        {fmtPct(report.coverage.overall)} overall ({report.coverage.matched_words.toLocaleString()}/
        {report.coverage.source_words.toLocaleString()} words · gate {fmtPct(report.gate.overall)} overall /{' '}
        {fmtPct(report.gate.leaf)} per leaf)
      </div>

      <div className="ingest-stats">
        <div className="ingest-stat">
          <span className="kicker">Coverage</span>
          <strong className={`mono ${report.passed ? 'stat-ok' : 'stat-warn'}`}>
            {fmtPct(report.coverage.overall)}
          </strong>
          <span className="meta">
            {report.leaves.length} author · {report.managed.length} managed
          </span>
        </div>
        <div className="ingest-stat">
          <span className="kicker">Lines</span>
          <strong className="mono">{report.dropped_lines.length} dropped</strong>
          <span className="meta">
            {droppedTotal}× dropped · {report.repeated_lines.length} repeated kept
          </span>
        </div>
        <div className="ingest-stat">
          <span className="kicker">LEP copy</span>
          <strong className="mono">{report.lep.copied} copied</strong>
          <span className="meta">
            {report.lep.held.length} held · {report.lep.revision_guessed.length} rev guessed
          </span>
        </div>
        <div className="ingest-stat">
          <span className="kicker">Pages</span>
          <strong className={`mono ${report.pages.start_unknown.length ? 'stat-warn' : ''}`}>
            {report.pages.unpaginated.length} unpaginated
          </strong>
          <span className="meta">{report.pages.start_unknown.length} start unknown</span>
        </div>
      </div>

      {lowLeaves.length > 0 ? (
        <div className="ingest-report-block warn">
          <p className="kicker">Leaves below {fmtPct(report.gate.leaf)} gate ({lowLeaves.length})</p>
          <div className="ingest-report-list">
            {lowLeaves.map((leaf) => (
              <div key={leaf.id} className="ingest-report-row">
                <div className="ingest-report-row-hd">
                  <span className="mono stat-warn">{fmtPct(leaf.coverage)}</span>
                  <span className="mono">{leaf.id}</span>
                  <span>{leaf.title}</span>
                  <span className="meta">
                    {leaf.matched_words}/{leaf.source_words}
                  </span>
                </div>
                {leaf.unmatched.length > 0 ? (
                  <p className="ingest-snippet">{leaf.unmatched.slice(0, 2).join(' · ')}</p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : worstLeaves.length > 0 ? (
        <details className="ingest-details">
          <summary>Lowest-coverage leaves ({worstLeaves.map((l) => `${l.id} ${fmtPct(l.coverage)}`).join(', ')})</summary>
          <div className="ingest-report-list">
            {worstLeaves.map((leaf) => (
              <div key={leaf.id} className="ingest-report-row-hd">
                <span className="mono">{fmtPct(leaf.coverage)}</span>
                <span className="mono">{leaf.id}</span>
                <span>{leaf.title}</span>
                <span className="meta">
                  {leaf.matched_words}/{leaf.source_words}
                </span>
              </div>
            ))}
          </div>
        </details>
      ) : null}

      {report.lep.held.length > 0 || report.lep.revision_guessed.length > 0 ? (
        <div className="ingest-report-block">
          <p className="kicker">LEP notes</p>
          <div className="ingest-report-list">
            {report.lep.held.map((row, idx) => (
              <div key={`held-${row.slot}-${idx}`} className="ingest-report-row-hd">
                <span className="mono stat-warn">HELD</span>
                <span className="mono">{row.slot}</span>
                <span>{row.reason}</span>
              </div>
            ))}
            {report.lep.revision_guessed.map((row, idx) => (
              <div key={`guess-${row.slot}-${idx}`} className="ingest-report-row-hd">
                <span className="mono">GUESSED</span>
                <span className="mono">{row.slot}</span>
                <span>{row.how}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {report.pages.unpaginated.length > 0 || report.pages.start_unknown.length > 0 ? (
        <div className="ingest-report-block">
          <p className="kicker">Page slots</p>
          {report.pages.start_unknown.length > 0 ? (
            <p className="modal-note">
              <strong className="stat-warn">Start unknown:</strong>{' '}
              <span className="mono">{report.pages.start_unknown.join(', ')}</span> (set <code>lep_start</code> to place)
            </p>
          ) : null}
          {report.pages.unpaginated.length > 0 ? (
            <p className="modal-note">
              <strong>Unpaginated:</strong>{' '}
              <span className="mono">{report.pages.unpaginated.join(', ')}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {report.dropped_lines.length > 0 || report.repeated_lines.length > 0 ? (
        <details className="ingest-details">
          <summary>
            Dropped &amp; repeated lines ({report.dropped_lines.length} dropped / {report.repeated_lines.length} repeated kept)
          </summary>
          <div className="ingest-report-list">
            {report.dropped_lines.map((row, idx) => (
              <div key={`drop-${idx}`} className="ingest-report-row-hd">
                <span className="mono">{row.count}×</span>
                <span className="mono">{row.reason}</span>
                <span>{row.text}</span>
              </div>
            ))}
            {report.repeated_lines.map((row, idx) => (
              <div key={`rep-${idx}`} className="ingest-report-row-hd">
                <span className="mono">{row.count}×</span>
                <span className="mono">kept</span>
                <span>{row.text}</span>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  )
}
