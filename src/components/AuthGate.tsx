import { useState, type FormEvent } from 'react'
import { api } from '../api.ts'
import type { AuthSession, AuthSetupBeginResult } from '../types.ts'

function formatSecret(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim()
}

export function AuthGate({
  session,
  onAuthenticated,
}: {
  session: AuthSession
  onAuthenticated: () => Promise<void>
}) {
  const [claimToken, setClaimToken] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pendingSetup, setPendingSetup] = useState<AuthSetupBeginResult | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  const [loginCode, setLoginCode] = useState('')
  const [copied, setCopied] = useState<'secret' | 'codes' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function copyText(kind: 'secret' | 'codes', text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
      window.setTimeout(() => setCopied((cur) => (cur === kind ? null : cur)), 1500)
    } catch {
      setCopied(null)
    }
  }

  async function handleSetupBegin(event: FormEvent) {
    event.preventDefault()
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const next = await api.authSetupBegin({
        claim_token: claimToken,
        email,
        password,
        name: name.trim() || undefined,
      })
      setPendingSetup(next)
      setTotpCode('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start workspace setup.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSetupComplete(event: FormEvent) {
    event.preventDefault()
    if (!pendingSetup) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.authSetupComplete({
        setup_token: pendingSetup.setup_token,
        totp_code: totpCode,
      })
      setRecoveryCodes(result.recovery_codes)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify authenticator code.')
    } finally {
      setBusy(false)
    }
  }

  async function handleLogin(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.authLogin({ email, password, code: loginCode })
      await onAuthenticated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card panel">
        <div className="auth-brand">
          <div className="wordmark">{session.brand}</div>
          <div className="mast-title">Controlled Manual Desk</div>
        </div>

        {error ? <div className="banner error">{error}</div> : null}

        {recoveryCodes ? (
          <div className="auth-form">
            <div className="panel-hd">RECOVERY CODES</div>
            <p className="modal-note">
              Save these one-time recovery codes now. They are shown only once and can sign you in if you lose
              access to your authenticator app.
            </p>
            <div className="auth-codes">
              {recoveryCodes.map((code) => (
                <code key={code}>{code}</code>
              ))}
            </div>
            <div className="auth-actions">
              <button
                className="btn ghost"
                type="button"
                onClick={() => void copyText('codes', recoveryCodes.join('\n'))}
              >
                {copied === 'codes' ? 'Copied' : 'Copy all codes'}
              </button>
              <button className="btn primary" type="button" onClick={() => void onAuthenticated()}>
                Enter workspace
              </button>
            </div>
          </div>
        ) : session.needs_setup && pendingSetup ? (
          <form className="auth-form" onSubmit={(event) => void handleSetupComplete(event)}>
            <div className="panel-hd">AUTHENTICATOR SETUP (REQUIRED)</div>
            <p className="modal-note">
              Add this account to your authenticator app (1Password, Google Authenticator, Apple Passwords, or
              Authy), then enter the 6-digit code to finish claiming this workspace.
            </p>
            <div className="auth-secret-box">
              <div className="kicker">Setup key for {pendingSetup.email}</div>
              <code className="auth-secret">{formatSecret(pendingSetup.totp_secret)}</code>
              <div className="auth-actions">
                <button
                  className="btn ghost"
                  type="button"
                  onClick={() => void copyText('secret', pendingSetup.totp_secret)}
                >
                  {copied === 'secret' ? 'Copied' : 'Copy key'}
                </button>
                <a className="btn ghost" href={pendingSetup.otpauth_uri}>
                  Open authenticator app
                </a>
              </div>
            </div>
            <label className="field">
              6-digit code
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                value={totpCode}
                disabled={busy}
                required
                onChange={(event) => setTotpCode(event.target.value)}
              />
            </label>
            <div className="auth-actions">
              <button
                className="btn ghost"
                type="button"
                disabled={busy}
                onClick={() => {
                  setPendingSetup(null)
                  setError(null)
                }}
              >
                Back
              </button>
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? 'Verifying…' : 'Complete setup'}
              </button>
            </div>
          </form>
        ) : session.needs_setup ? (
          <form className="auth-form" onSubmit={(event) => void handleSetupBegin(event)}>
            <div className="panel-hd">CLAIM WORKSPACE</div>
            {!session.claim_configured ? (
              <div className="banner error">
                Workspace setup code (<code>ADMIN_CLAIM_TOKEN</code>) is not configured on this server yet.
              </div>
            ) : null}
            <p className="modal-note">
              Enter your one-time setup code and create the administrator login for this workspace. Two-factor
              authentication is required.
            </p>
            <label className="field">
              Setup code
              <input
                type="password"
                autoComplete="off"
                value={claimToken}
                disabled={busy || !session.claim_configured}
                required
                onChange={(event) => setClaimToken(event.target.value)}
              />
            </label>
            <label className="field">
              Administrator name
              <input
                type="text"
                placeholder="Chief Pilot"
                value={name}
                disabled={busy || !session.claim_configured}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="field">
              Work email
              <input
                type="email"
                autoComplete="email"
                placeholder="chief.pilot@operator.com"
                value={email}
                disabled={busy || !session.claim_configured}
                required
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label className="field">
              Password (minimum 12 characters)
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={password}
                disabled={busy || !session.claim_configured}
                required
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="field">
              Confirm password
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={confirmPassword}
                disabled={busy || !session.claim_configured}
                required
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            </label>
            <div className="auth-actions">
              <button className="btn primary" type="submit" disabled={busy || !session.claim_configured}>
                {busy ? 'Preparing…' : 'Continue to authenticator'}
              </button>
            </div>
          </form>
        ) : (
          <form className="auth-form" onSubmit={(event) => void handleLogin(event)}>
            <div className="panel-hd">SIGN IN</div>
            <label className="field">
              Work email
              <input
                type="email"
                autoComplete="username"
                value={email}
                disabled={busy}
                required
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label className="field">
              Password
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                required
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="field">
              Authenticator code (or recovery code)
              <input
                type="text"
                autoComplete="one-time-code"
                placeholder="123456"
                value={loginCode}
                disabled={busy}
                required
                onChange={(event) => setLoginCode(event.target.value)}
              />
            </label>
            <div className="auth-actions">
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
