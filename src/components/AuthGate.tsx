import { useEffect, useState, type FormEvent } from 'react'
import { api } from '../api.ts'
import type { AuthSession, AuthSetupBeginResult } from '../types.ts'

const PENDING_SETUP_KEY = 'revdesk_pending_setup_token'

type MfaChoice = 'totp' | 'email' | 'none'

function formatSecret(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim()
}

function defaultMfaMethod(session: AuthSession): MfaChoice {
  if (session.mfa_optional) return 'none'
  if (session.mail_configured) return 'email'
  return 'totp'
}

function mfaChoicesFor(session: AuthSession): Array<{ value: MfaChoice; label: string }> {
  if (session.mfa_optional) {
    return session.mail_configured
      ? [
          { value: 'none', label: 'No 2FA (verify email only)' },
          { value: 'email', label: 'Email 6-digit code' },
          { value: 'totp', label: 'Authenticator app (TOTP)' },
        ]
      : [
          { value: 'none', label: 'No 2FA' },
          { value: 'totp', label: 'Authenticator app (TOTP)' },
        ]
  }
  return session.mail_configured
    ? [
        { value: 'email', label: 'Email 6-digit code (default)' },
        { value: 'totp', label: 'Authenticator app (TOTP)' },
      ]
    : [{ value: 'totp', label: 'Authenticator app (TOTP)' }]
}

export function AuthGate({
  session,
  onAuthenticated,
}: {
  session: AuthSession
  onAuthenticated: () => Promise<void>
}) {
  const [initialUrlParams] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    return {
      claim: params.get('claim')?.trim() ?? '',
      reset: params.get('reset')?.trim() ?? '',
    }
  })

  const [claimToken, setClaimToken] = useState(initialUrlParams.claim)
  const [resetToken, setResetToken] = useState(initialUrlParams.reset)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [mfaMethod, setMfaMethod] = useState<MfaChoice>(() => defaultMfaMethod(session))
  const [pendingSetup, setPendingSetup] = useState<AuthSetupBeginResult | null>(null)
  const [verifyCode, setVerifyCode] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  const [savedAck, setSavedAck] = useState(false)
  const [loginCode, setLoginCode] = useState('')
  const [challengeToken, setChallengeToken] = useState<string | null>(null)
  const [view, setView] = useState<'default' | 'forgot' | 'reset'>(() =>
    initialUrlParams.reset ? 'reset' : 'default',
  )
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState<'secret' | 'codes' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (initialUrlParams.claim || initialUrlParams.reset) {
      window.history.replaceState({}, '', window.location.pathname)
    }
  }, [initialUrlParams.claim, initialUrlParams.reset])

  useEffect(() => {
    if (!session.needs_setup) {
      window.sessionStorage.removeItem(PENDING_SETUP_KEY)
      return
    }
    const stored = window.sessionStorage.getItem(PENDING_SETUP_KEY)
    if (!stored) return
    let cancelled = false
    api.authSetupPending(stored).then(
      (res) => {
        if (!cancelled) setPendingSetup(res)
      },
      () => {
        window.sessionStorage.removeItem(PENDING_SETUP_KEY)
      },
    )
    return () => {
      cancelled = true
    }
  }, [session.needs_setup])

  const choices = mfaChoicesFor(session)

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
    setNotice(null)
    try {
      const next = await api.authSetupBegin({
        claim_token: claimToken,
        email,
        password,
        name: name.trim() || undefined,
        mfa_method: mfaMethod,
      })
      if (next.completed) {
        window.sessionStorage.removeItem(PENDING_SETUP_KEY)
        await onAuthenticated()
        return
      }
      if (next.setup_token) {
        window.sessionStorage.setItem(PENDING_SETUP_KEY, next.setup_token)
      }
      setPendingSetup(next)
      setVerifyCode('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start workspace setup.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSetupComplete(event: FormEvent) {
    event.preventDefault()
    if (!pendingSetup?.setup_token) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.authSetupComplete({
        setup_token: pendingSetup.setup_token,
        code: verifyCode,
      })
      window.sessionStorage.removeItem(PENDING_SETUP_KEY)
      if (result.recovery_codes.length > 0) {
        setSavedAck(false)
        setRecoveryCodes(result.recovery_codes)
      } else {
        await onAuthenticated()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify code.')
    } finally {
      setBusy(false)
    }
  }

  async function handleLogin(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.authLogin({
        email,
        password,
        code: challengeToken || session.login_mfa_mode === 'totp' ? loginCode : undefined,
        challenge_token: challengeToken ?? undefined,
      })
      if (res.challenge_required && res.challenge_token) {
        setChallengeToken(res.challenge_token)
        setLoginCode('')
        setNotice('We sent a 6-digit verification code to your email. Enter it below to finish signing in.')
        return
      }
      await onAuthenticated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.')
    } finally {
      setBusy(false)
    }
  }

  async function handleForgotPassword(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await api.authPasswordResetRequest(email)
      setNotice('If that email matches the workspace administrator, a reset link has been sent.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to request password reset.')
    } finally {
      setBusy(false)
    }
  }

  async function handleResetConfirm(event: FormEvent) {
    event.preventDefault()
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await api.authPasswordResetConfirm({ token: resetToken, password })
      setResetToken('')
      setPassword('')
      setConfirmPassword('')
      setChallengeToken(null)
      setLoginCode('')
      setView('default')
      setNotice('Password updated. Sign in with your new password.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.')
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
        {notice ? <div className="banner ok">{notice}</div> : null}

        {recoveryCodes ? (
          <div className="auth-form">
            <div className="panel-hd">RECOVERY CODES</div>
            <p className="modal-note">
              Save these one-time recovery codes now. They are shown only once and can sign you in if you lose
              access to your second factor.
            </p>
            <div className="auth-codes">
              {recoveryCodes.map((code) => (
                <code key={code}>{code}</code>
              ))}
            </div>
            <label className="auth-check">
              <input
                type="checkbox"
                checked={savedAck}
                onChange={(event) => setSavedAck(event.target.checked)}
              />
              <span>I have saved these recovery codes in a safe place</span>
            </label>
            <div className="auth-actions">
              <button
                className="btn ghost"
                type="button"
                onClick={() => void copyText('codes', recoveryCodes.join('\n'))}
              >
                {copied === 'codes' ? 'Copied' : 'Copy all codes'}
              </button>
              <button
                className="btn primary"
                type="button"
                disabled={!savedAck}
                onClick={() => void onAuthenticated()}
              >
                Enter workspace
              </button>
            </div>
          </div>
        ) : session.needs_setup && pendingSetup ? (
          <form className="auth-form" onSubmit={(event) => void handleSetupComplete(event)}>
            <div className="panel-hd">
              {pendingSetup.mfa_method === 'totp' ? 'AUTHENTICATOR SETUP (REQUIRED)' : 'VERIFY YOUR EMAIL'}
            </div>
            {pendingSetup.mfa_method === 'totp' && pendingSetup.totp_secret ? (
              <>
                <p className="modal-note">
                  Add this account to your authenticator app (1Password, Google Authenticator, Apple Passwords,
                  or Authy), then enter the 6-digit code to finish claiming this workspace.
                </p>
                <div className="auth-secret-box">
                  <div className="kicker">Setup key for {pendingSetup.email}</div>
                  <code className="auth-secret">{formatSecret(pendingSetup.totp_secret)}</code>
                  <div className="auth-actions">
                    <button
                      className="btn ghost"
                      type="button"
                      onClick={() => void copyText('secret', pendingSetup.totp_secret ?? '')}
                    >
                      {copied === 'secret' ? 'Copied' : 'Copy key'}
                    </button>
                    {pendingSetup.otpauth_uri ? (
                      <a className="btn ghost" href={pendingSetup.otpauth_uri}>
                        Open authenticator app
                      </a>
                    ) : null}
                  </div>
                </div>
              </>
            ) : (
              <p className="modal-note">
                We sent a 6-digit verification code to <strong>{pendingSetup.email}</strong>. Enter it below to
                finish setup.
              </p>
            )}
            <label className="field">
              6-digit code
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                value={verifyCode}
                disabled={busy}
                required
                onChange={(event) => setVerifyCode(event.target.value)}
              />
            </label>
            <div className="auth-actions">
              <button
                className="btn ghost"
                type="button"
                disabled={busy}
                onClick={() => {
                  window.sessionStorage.removeItem(PENDING_SETUP_KEY)
                  setPendingSetup(null)
                  setError(null)
                }}
              >
                Start over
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
              {session.mfa_optional
                ? 'Enter your one-time setup code and create the administrator login for this workspace.'
                : 'Enter your one-time setup code and create the administrator login for this workspace. Two-factor authentication is required.'}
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
                placeholder="Workspace Admin"
                value={name}
                disabled={busy || !session.claim_configured}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="field">
              Work email
              <input
                type="email"
                autoComplete="username"
                placeholder="admin@operator.com"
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
            {choices.length > 1 ? (
              <div className="field">
                <span>{session.mfa_optional ? 'Two-factor authentication (optional)' : 'Two-factor method'}</span>
                <div className="auth-options">
                  {choices.map((opt) => (
                    <label key={opt.value} className="auth-check">
                      <input
                        type="radio"
                        name="mfa_method"
                        value={opt.value}
                        checked={mfaMethod === opt.value}
                        disabled={busy || !session.claim_configured}
                        onChange={() => setMfaMethod(opt.value)}
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="auth-actions">
              <button className="btn primary" type="submit" disabled={busy || !session.claim_configured}>
                {busy ? 'Preparing…' : 'Continue'}
              </button>
            </div>
          </form>
        ) : view === 'reset' && resetToken ? (
          <form className="auth-form" onSubmit={(event) => void handleResetConfirm(event)}>
            <div className="panel-hd">RESET PASSWORD</div>
            <p className="modal-note">Choose a new administrator password (minimum 12 characters).</p>
            <label className="field">
              New password
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={password}
                disabled={busy}
                required
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="field">
              Confirm new password
              <input
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={confirmPassword}
                disabled={busy}
                required
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            </label>
            <div className="auth-actions">
              <button
                className="btn ghost"
                type="button"
                disabled={busy}
                onClick={() => {
                  setResetToken('')
                  setView('default')
                  setError(null)
                }}
              >
                Back to sign in
              </button>
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>
        ) : view === 'forgot' ? (
          <form className="auth-form" onSubmit={(event) => void handleForgotPassword(event)}>
            <div className="panel-hd">FORGOT PASSWORD</div>
            <p className="modal-note">
              Enter your administrator email and we will send a single-use password reset link.
            </p>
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
            <div className="auth-actions">
              <button
                className="btn ghost"
                type="button"
                disabled={busy}
                onClick={() => {
                  setView('default')
                  setError(null)
                  setNotice(null)
                }}
              >
                Back to sign in
              </button>
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? 'Sending…' : 'Send reset link'}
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
                disabled={busy || Boolean(challengeToken)}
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
                disabled={busy || Boolean(challengeToken)}
                required
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {session.login_mfa_mode === 'totp' || challengeToken ? (
              <label className="field">
                {challengeToken ? 'Email verification code (or recovery code)' : 'Authenticator code (or recovery code)'}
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
            ) : null}
            <div className="auth-actions">
              {challengeToken ? (
                <button
                  className="btn ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setChallengeToken(null)
                    setLoginCode('')
                    setNotice(null)
                    setError(null)
                  }}
                >
                  Cancel
                </button>
              ) : session.mail_configured ? (
                <button
                  className="auth-link"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView('forgot')
                    setError(null)
                    setNotice(null)
                  }}
                >
                  Forgot password?
                </button>
              ) : null}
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
