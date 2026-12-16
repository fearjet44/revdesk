import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api } from './api.ts'
import { ChangeView } from './components/ChangeView.tsx'
import { ConfigView } from './components/ConfigView.tsx'
import { DeskHome } from './components/DeskHome.tsx'
import { DoctorView } from './components/DoctorView.tsx'
import { IngestDialog } from './components/IngestDialog.tsx'
import { IssuedSection } from './components/IssuedSection.tsx'
import { IssueView } from './components/IssueView.tsx'
import { ManualPdfView } from './components/ManualPdfView.tsx'
import { ManagedSection } from './components/ManagedSection.tsx'
import { ManualView } from './components/ManualView.tsx'
import { SectionDesk } from './components/SectionDesk.tsx'
import { StatusLamp } from './components/StatusLamp.tsx'
import { useFileDropGuard } from './components/useFileDropGuard.ts'
import type { DeskPayload, DoctorReport, LibraryInfo } from './types.ts'

export default function App() {
  useFileDropGuard()
  return (
    <Routes>
      <Route path="/issues/:issueId/pdf" element={<ManualPdfView />} />
      <Route path="*" element={<DeskApp />} />
    </Routes>
  )
}

function DeskApp() {
  const location = useLocation()
  const navigate = useNavigate()
  const [doctor, setDoctor] = useState<DoctorReport | null>(null)
  const [desk, setDesk] = useState<DeskPayload | null>(null)
  const [library, setLibrary] = useState<LibraryInfo | null>(null)
  const [ingestOpen, setIngestOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function refresh() {
    try {
      const [nextDesk, nextLibrary] = await Promise.all([api.desk(), api.config()])
      setDesk(nextDesk)
      setLibrary(nextLibrary)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read the control library.')
    }
  }

  useEffect(() => {
    void refresh()
  }, [location.pathname])

  const pathRef = useRef(location.pathname)
  useEffect(() => {
    pathRef.current = location.pathname
  }, [location.pathname])
  useEffect(() => {
    api.doctor().then(
      (report) => {
        setDoctor(report)
        // Only a desk still at "/" is taken over; a deep link or a page the user already chose wins.
        if (!report.ok && pathRef.current === '/') navigate('/prerequisites')
      },
      () => setDoctor(null),
    )
  }, [navigate])

  const openChanges = (desk?.changes ?? []).filter(
    (change) => change.status !== 'launched' && change.status !== 'withdrawn',
  )
  const currentIssued = new Set(
    (desk?.manuals ?? []).map((manual) => manual.current_issued).filter((id): id is string => Boolean(id)),
  )
  const issuedBooks = (desk?.issues ?? []).filter((issue) => currentIssued.has(issue.id))

  return (
    <div className="desk">
      <header className="mast">
        <div className="mast-brand">
          <Link className="wordmark" to="/">
            REVDESK
          </Link>
          <div className="mast-title">Controlled Manual Desk</div>
        </div>
        <div className="mast-tools">
          <button className="btn" type="button" onClick={() => setIngestOpen(true)}>
            Ingest a book
          </button>
          <NavLink className="btn ghost" to="/prerequisites">
            Prerequisites
          </NavLink>
          <NavLink className="btn ghost" to="/config">
            Config
          </NavLink>
          <div className="mast-meta">
            {library?.demo
              ? 'DEMO WORKSPACE · PRACTICE BOOKS ONLY'
              : library?.hosted
                ? 'HOSTED WORKSPACE'
                : library?.bound
                  ? 'BOUND LIBRARY · NO AUTH'
                  : 'LOCAL LIBRARY · NO AUTH · FILE-BACKED'}
          </div>
        </div>
      </header>

      <aside className="rail">
        <nav className="rail-block">
          <h2>Manuals</h2>
          {(desk?.manuals ?? []).map((manual) => (
            <NavLink key={manual.id} to={`/manuals/${manual.id}`} className={({ isActive }) => `rail-item ${isActive ? 'active' : ''}`}>
              <span className="id">{manual.abbrev}</span>
              <span className="name">{manual.title}</span>
              <span className="rev">{manual.current_issued ?? `R${manual.next_revision}?`}</span>
            </NavLink>
          ))}
        </nav>
        <nav className="rail-block">
          <h2>Open changes</h2>
          {openChanges.length === 0 ? <div className="empty">None on the desk.</div> : null}
          {openChanges.map((change) => (
            <NavLink key={change.id} to={`/changes/${change.id}`} className={({ isActive }) => `rail-item ${isActive ? 'active' : ''}`}>
              <span className="id">{change.id}</span>
              <span className="name">{change.title}</span>
              <StatusLamp status={change.status} />
            </NavLink>
          ))}
        </nav>
        <nav className="rail-block">
          <h2>Issued</h2>
          {issuedBooks.map((issue) => {
            const manual = (desk?.manuals ?? []).find((item) => item.id === issue.manual)
            return (
              <NavLink key={issue.id} to={`/issues/${issue.id}`} className={({ isActive }) => `rail-item ${isActive ? 'active' : ''}`}>
                <span className="id">{manual?.abbrev ?? issue.id}</span>
                <span className="name">{manual?.title ?? issue.summary}</span>
                <span className="rev">{issue.id}</span>
              </NavLink>
            )
          })}
        </nav>
      </aside>

      <main className="stage">
        {library?.demo ? (
          <div className="banner">
            Demo workspace — practice manuals only. Changes here reset periodically.
          </div>
        ) : null}
        {doctor && !doctor.ok ? (
          <div className="banner doctor-banner">
            Some tools Revdesk needs are missing.
            <Link to="/prerequisites">See prerequisites</Link>
          </div>
        ) : null}
        {error ? <div className="banner error">{error}</div> : null}
        <Routes>
          <Route path="/" element={<DeskHome desk={desk} onIngest={() => setIngestOpen(true)} />} />
          <Route path="/prerequisites" element={<DoctorView onChecked={setDoctor} />} />
          <Route path="/config" element={<ConfigView onChanged={refresh} />} />
          <Route path="/manuals/:manualId" element={<ManualView onChanged={refresh} />} />
          <Route path="/manuals/:manualId/sections/:sectionId" element={<ManagedSection />} />
          <Route path="/issues/:issueId/sections/:sectionId" element={<IssuedSection />} />
          <Route path="/changes/:changeId/sections/:sectionId" element={<SectionDesk onChanged={refresh} />} />
          <Route path="/changes/:changeId/*" element={<ChangeView onChanged={refresh} />} />
          <Route path="/issues/:issueId" element={<IssueView />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      {ingestOpen ? (
        <IngestDialog
          onClose={() => setIngestOpen(false)}
          onDone={async () => {
            await refresh()
          }}
        />
      ) : null}
    </div>
  )
}
