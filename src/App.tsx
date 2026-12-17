import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api, setUnauthorizedHandler } from './api.ts'
import { AuthGate } from './components/AuthGate.tsx'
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
import type { AuthSession, DeskPayload, DoctorReport, LibraryInfo } from './types.ts'

export default function App() {
  useFileDropGuard()
  const [session, setSession] = useState<AuthSession | null>(null)
  const [sessionError, setSessionError] = useState<string | null>(null)

  const refreshSession = useCallback(async () => {
    try {
      const next = await api.authSession()
      setSession(next)
      setSessionError(null)
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : 'Unable to reach workspace.')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    api.authSession().then(
      (next) => {
        if (cancelled) return
        setSession(next)
        setSessionError(null)
      },
      (err: unknown) => {
        if (cancelled) return
        setSessionError(err instanceof Error ? err.message : 'Unable to reach workspace.')
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => setUnauthorizedHandler(null)
  }, [refreshSession])

  useEffect(() => {
    const brand = session?.brand || 'REVDESK'
    document.title = `${brand} — Controlled Manual Desk`
  }, [session?.brand])

  async function signOut() {
    try {
      await api.authLogout()
    } finally {
      await refreshSession()
    }
  }

  if (!session) {
    return (
      <div className="auth-shell">
        <div className="auth-card panel">
          {sessionError ? (
            <div className="auth-form">
              <div className="banner error">{sessionError}</div>
              <div className="auth-actions">
                <button className="btn primary" type="button" onClick={() => void refreshSession()}>
                  Retry
                </button>
              </div>
            </div>
          ) : (
            <div className="empty">Loading workspace…</div>
          )}
        </div>
      </div>
    )
  }

  if (session.hosted && !session.authenticated) {
    return <AuthGate session={session} onAuthenticated={refreshSession} />
  }

  return (
    <Routes>
      <Route path="/issues/:issueId/pdf" element={<ManualPdfView brand={session.brand} />} />
      <Route path="*" element={<DeskApp session={session} onSignOut={signOut} />} />
    </Routes>
  )
}

function DeskApp({ session, onSignOut }: { session: AuthSession; onSignOut: () => Promise<void> }) {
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

  const brand = library?.brand || session.brand || 'REVDESK'
  const proseBrand = brand === 'REVDESK' ? 'Revdesk' : brand

  return (
    <div className="desk">
      <header className="mast">
        <div className="mast-brand">
          <Link className="wordmark" to="/">
            {brand}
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
              : session.hosted && session.user
                ? `HOSTED WORKSPACE · ${session.user.email}`
                : library?.hosted
                  ? 'HOSTED WORKSPACE'
                  : library?.bound
                    ? 'BOUND LIBRARY · NO AUTH'
                    : 'LOCAL LIBRARY · NO AUTH · FILE-BACKED'}
          </div>
          {session.hosted && session.authenticated ? (
            <button className="btn ghost" type="button" onClick={() => void onSignOut()}>
              Sign out
            </button>
          ) : null}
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
            Some tools {proseBrand} needs are missing.
            <Link to="/prerequisites">See prerequisites</Link>
          </div>
        ) : null}
        {error ? <div className="banner error">{error}</div> : null}
        <Routes>
          <Route path="/" element={<DeskHome desk={desk} onIngest={() => setIngestOpen(true)} />} />
          <Route path="/prerequisites" element={<DoctorView brand={proseBrand} onChecked={setDoctor} />} />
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
          brand={proseBrand}
          onClose={() => setIngestOpen(false)}
          onDone={async () => {
            await refresh()
          }}
        />
      ) : null}
    </div>
  )
}
