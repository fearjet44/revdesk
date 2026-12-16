import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import type { LibraryInfo, LibrarySyncResult } from '../types.ts'

function describeSync(res: LibrarySyncResult): string {
  if (res.skipped) return res.reason || 'Nothing to sync in solo mode.'
  if (!res.ok && res.tag_mismatches.length) {
    return 'One or more issued records do not match the shared library; nothing was overwritten.'
  }
  const updates = res.pulled_commits + res.fetched_tags.length
  const shared = res.pushed_commits + res.pushed_tags.length
  if (!updates && !shared) return 'Library is up to date.'
  const parts: string[] = []
  if (updates) parts.push(`downloaded ${updates} update${updates === 1 ? '' : 's'}`)
  if (shared) parts.push(`shared ${shared} update${shared === 1 ? '' : 's'}`)
  return `Library synced: ${parts.join(', ')}.`
}

export function ConfigView({ onChanged }: { onChanged: () => Promise<void> }) {
  const [info, setInfo] = useState<LibraryInfo | null>(null)
  const [remote, setRemote] = useState('')
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .config()
      .then((data) => {
        if (cancelled) return
        setInfo(data)
        setRemote(data.remote)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to read desk config.')
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function save() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await api.saveConfig(remote.trim())
      setInfo(next)
      setRemote(next.remote)
      setNotice('Config saved.')
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save desk config.')
    } finally {
      setBusy(false)
    }
  }

  async function syncNow() {
    setSyncing(true)
    setError(null)
    setNotice(null)
    try {
      const result = await api.sync()
      if (!result.ok) {
        setError(describeSync(result))
      } else {
        setNotice(describeSync(result))
      }
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sync the shared library.')
    } finally {
      setSyncing(false)
    }
  }

  async function disconnect() {
    setRemote('')
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await api.saveConfig('')
      setInfo(next)
      setRemote('')
      setNotice('Config saved.')
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect the library.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <p className="kicker">Desk config</p>
          <h1>Shared library</h1>
          <p className="lede">
            Solo uses the sample books in this library and needs no account. Paste a manuals-library URL to
            bind a shared library. Identities stay off until company mode.
          </p>
        </div>
      </div>

      {error ? <div className="banner error">{error}</div> : null}
      {notice ? <div className="banner ok">{notice}</div> : null}

      <section className="panel">
        <div className="panel-hd">LIBRARY</div>
        <div className="config-form">
          <label className="field">
            Manuals library URL
            <input
              type="text"
              value={remote}
              placeholder="https://example.com/your-company/manuals"
              disabled={busy || syncing}
              onChange={(event) => {
                setRemote(event.target.value)
                setNotice(null)
              }}
            />
          </label>
          <p className="modal-note">
            {info?.bound
              ? 'This desk is bound to a shared library. Empty the field and save to return to solo.'
              : 'Empty is solo: the sample books on this desk.'}
          </p>
          <div className="config-actions">
            <button className="btn primary" type="button" disabled={busy || syncing} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            {info?.bound ? (
              <>
                <button className="btn" type="button" disabled={busy || syncing} onClick={() => void syncNow()}>
                  {syncing ? 'Syncing…' : 'Sync now'}
                </button>
                <button className="btn ghost" type="button" disabled={busy || syncing} onClick={() => void disconnect()}>
                  Disconnect
                </button>
              </>
            ) : null}
          </div>
        </div>
      </section>
    </>
  )
}
