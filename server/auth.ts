import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { brandName, hostedPlan, publicUrl, userConfigPath } from './config.ts'
import { isMailConfigured, sendMail } from './mail.ts'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const SESSION_COOKIE = 'revdesk_session'
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60
const MAX_SESSIONS = 20
const SETUP_TTL_MS = 15 * 60 * 1000
const EMAIL_CODE_TTL_MS = 10 * 60 * 1000
const WELCOME_CLAIM_TTL_MS = 72 * 60 * 60 * 1000
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000
const RATE_WINDOW_MS = 15 * 60 * 1000
const RATE_MAX_FAILS = 10
const MIN_PASSWORD_LEN = 12
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type MfaMethod = 'totp' | 'email' | 'none'

type AdminRecord = {
  email: string
  name: string
  role: 'admin'
  password_hash: string
  mfa_method: MfaMethod
  totp_secret: string | null
  last_totp_step: number | null
  email_verified: boolean
  recovery_hashes: string[]
  created_at: string
}

type SessionRecord = {
  token_hash: string
  email: string
  created_at: string
  expires_at: string
}

type WelcomeClaimRecord = {
  token_hash: string
  email: string
  name: string | null
  expires_at: string
  sent_at: string
}

type PendingSetupRecord = {
  token_hash: string
  email: string
  name: string
  password_hash: string
  mfa_method: MfaMethod
  totp_secret: string | null
  email_code_hash: string | null
  email_code_expires_at: string | null
  expires_at: string
}

type LoginChallengeRecord = {
  token_hash: string
  email: string
  code_hash: string
  expires_at: string
}

type PasswordResetRecord = {
  token_hash: string
  email: string
  expires_at: string
}

type HostedAuthState = {
  version: 1
  signing_key: string
  admin: AdminRecord | null
  sessions: SessionRecord[]
  welcome_claim: WelcomeClaimRecord | null
  pending_setup: PendingSetupRecord | null
  login_challenge: LoginChallengeRecord | null
  password_reset: PasswordResetRecord | null
}

const failedAttempts = new Map<string, number[]>()

function isHosted(): boolean {
  return process.env.REVDESK_HOSTED === '1'
}

function isDemo(): boolean {
  return process.env.REVDESK_DEMO_MODE === '1'
}

export function resolveAuthDir(): string {
  const explicit = process.env.REVDESK_AUTH_DIR?.trim()
  if (explicit) return path.resolve(explicit)
  const data = process.env.REVDESK_DATA?.trim()
  if (data) return path.join(path.dirname(path.resolve(data)), '.revdesk-auth')
  return path.join(path.dirname(userConfigPath()), 'hosted-auth')
}

export function authStatePath(): string {
  return path.join(resolveAuthDir(), 'auth.json')
}

function newState(): HostedAuthState {
  return {
    version: 1,
    signing_key: randomBytes(32).toString('hex'),
    admin: null,
    sessions: [],
    welcome_claim: null,
    pending_setup: null,
    login_challenge: null,
    password_reset: null,
  }
}

function normalizeAdmin(raw: Partial<AdminRecord> | null | undefined): AdminRecord | null {
  if (!raw || typeof raw.email !== 'string' || typeof raw.password_hash !== 'string') return null
  const mfa: MfaMethod =
    raw.mfa_method === 'email' || raw.mfa_method === 'none' || raw.mfa_method === 'totp'
      ? raw.mfa_method
      : 'totp'
  return {
    email: raw.email,
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Workspace Admin',
    role: 'admin',
    password_hash: raw.password_hash,
    mfa_method: mfa,
    totp_secret: typeof raw.totp_secret === 'string' ? raw.totp_secret : null,
    last_totp_step: typeof raw.last_totp_step === 'number' ? raw.last_totp_step : null,
    email_verified: typeof raw.email_verified === 'boolean' ? raw.email_verified : true,
    recovery_hashes: Array.isArray(raw.recovery_hashes) ? raw.recovery_hashes : [],
    created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
  }
}

function readAuthState(): HostedAuthState | null {
  const file = authStatePath()
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<HostedAuthState>
    if (!raw || raw.version !== 1 || typeof raw.signing_key !== 'string' || !raw.signing_key) {
      return null
    }
    return {
      version: 1,
      signing_key: raw.signing_key,
      admin: normalizeAdmin(raw.admin),
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      welcome_claim: raw.welcome_claim ?? null,
      pending_setup: raw.pending_setup ?? null,
      login_challenge: raw.login_challenge ?? null,
      password_reset: raw.password_reset ?? null,
    }
  } catch {
    return null
  }
}

function writeAuthState(state: HostedAuthState): void {
  const dir = resolveAuthDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const now = Date.now()
  const activeSessions = state.sessions
    .filter((s) => Date.parse(s.expires_at) > now)
    .slice(-MAX_SESSIONS)
  const next: HostedAuthState = {
    version: 1,
    signing_key: state.signing_key,
    admin: state.admin,
    sessions: activeSessions,
    welcome_claim: state.welcome_claim,
    pending_setup: state.pending_setup,
    login_challenge: state.login_challenge,
    password_reset: state.password_reset,
  }
  const target = authStatePath()
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, target)
}

export function base32Encode(buf: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return out
}

export function base32Decode(str: string): Buffer {
  const cleaned = str.toUpperCase().replace(/[\s=-]+/g, '')
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx < 0) throw new Error(`Invalid Base32 character: ${ch}`)
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

function totpForStep(secretKey: Buffer, step: number): string {
  const counter = Buffer.alloc(8)
  const hi = Math.floor(step / 0x1_0000_0000)
  const lo = step >>> 0
  counter.writeUInt32BE(hi, 0)
  counter.writeUInt32BE(lo, 4)
  const digest = createHmac('sha1', secretKey).update(counter).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const binCode =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)
  return String(binCode % 1_000_000).padStart(6, '0')
}

export function totpCode(secretBase32: string, timestampMs = Date.now(), stepSec = 30): string {
  const key = base32Decode(secretBase32)
  const step = Math.floor(timestampMs / (stepSec * 1000))
  return totpForStep(key, step)
}

export function verifyTotpCode(
  secretBase32: string,
  input: string,
  opts?: { nowMs?: number; window?: number; lastUsedStep?: number | null },
): { valid: boolean; step: number | null } {
  const cleaned = input.replace(/[\s-]+/g, '')
  if (!/^\d{6}$/.test(cleaned)) return { valid: false, step: null }
  let key: Buffer
  try {
    key = base32Decode(secretBase32)
  } catch {
    return { valid: false, step: null }
  }
  const nowMs = opts?.nowMs ?? Date.now()
  const window = opts?.window ?? 1
  const lastUsedStep = opts?.lastUsedStep ?? null
  const currentStep = Math.floor(nowMs / 30_000)
  const inputBuf = Buffer.from(cleaned, 'ascii')

  for (let offset = -window; offset <= window; offset += 1) {
    const step = currentStep + offset
    if (step < 0) continue
    if (lastUsedStep !== null && step <= lastUsedStep) continue
    const expected = Buffer.from(totpForStep(key, step), 'ascii')
    if (timingSafeEqual(inputBuf, expected)) {
      return { valid: true, step }
    }
  }
  return { valid: false, step: null }
}

export function buildOtpAuthUri(issuer: string, email: string, secretBase32: string): string {
  const encIssuer = encodeURIComponent(issuer)
  const encEmail = encodeURIComponent(email)
  return `otpauth://totp/${encIssuer}:${encEmail}?secret=${secretBase32}&issuer=${encIssuer}&algorithm=SHA1&digits=6&period=30`
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 })
  return `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, saltHex, hashHex] = parts
  if (!saltHex || !hashHex || saltHex.length % 2 !== 0 || hashHex.length % 2 !== 0) return false
  try {
    const salt = Buffer.from(saltHex, 'hex')
    const expected = Buffer.from(hashHex, 'hex')
    const actual = scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1 })
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = []
  for (let i = 0; i < count; i += 1) {
    const bytes = randomBytes(8)
    let raw = ''
    for (let j = 0; j < 8; j += 1) {
      raw += RECOVERY_ALPHABET[bytes[j] % RECOVERY_ALPHABET.length]
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`)
  }
  return codes
}

export function hashRecoveryCode(signingKey: string, code: string): string {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return createHmac('sha256', signingKey).update(normalized).digest('hex')
}

export function verifyClaimToken(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided.trim()).digest()
  const b = createHash('sha256').update(expected.trim()).digest()
  return timingSafeEqual(a, b)
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function hmacHex(signingKey: string, value: string): string {
  return createHmac('sha256', signingKey).update(value).digest('hex')
}

function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  if (!aHex || aHex.length !== bHex.length) return false
  const a = Buffer.from(aHex, 'utf8')
  const b = Buffer.from(bHex, 'utf8')
  return timingSafeEqual(a, b)
}

function generateEmailCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

function hasValidWelcomeClaim(state: HostedAuthState | null): boolean {
  if (!state?.welcome_claim) return false
  return Date.parse(state.welcome_claim.expires_at) > Date.now()
}

function matchesWelcomeClaim(state: HostedAuthState, provided: string): boolean {
  if (!hasValidWelcomeClaim(state) || !state.welcome_claim) return false
  const clean = provided.trim()
  if (!clean) return false
  return timingSafeEqualHex(sha256Hex(clean), state.welcome_claim.token_hash)
}

function buildWelcomeEmailText(opts: {
  brand: string
  recipientName: string
  claimUrl: string
  expiresAt: string
  mfaOptional: boolean
  mailConfigured: boolean
}): string {
  const greeting = opts.recipientName ? `Hi ${opts.recipientName},` : 'Hello,'
  const twoFactorLine = opts.mfaOptional
    ? opts.mailConfigured
      ? '- Email verification & optional 2FA: During setup, you will verify your email with a 6-digit code. Two-factor authentication (2FA) is optional on Solo workspaces and can be enabled during setup or later.'
      : '- Two-factor authentication (2FA): Optional on Solo workspaces.'
    : opts.mailConfigured
      ? '- Two-factor authentication (2FA): Required on Team workspaces. During setup, choose a 6-digit email verification code (default) or an authenticator app (TOTP), and save your recovery codes.'
      : '- Two-factor authentication (2FA): Required on Team workspaces using an authenticator app (TOTP). Save your recovery codes.'
  return [
    greeting,
    '',
    `Your ${opts.brand} workspace is ready to claim.`,
    '',
    'Open this single-use setup link to create your administrator account:',
    opts.claimUrl,
    '',
    'What to expect during setup:',
    '- Work email and password: Enter your administrator email and choose a password (at least 12 characters).',
    twoFactorLine,
    '',
    `This single-use link expires in 72 hours (${opts.expiresAt}).`,
  ].join('\n')
}

async function sendWelcomeClaimEmail(
  email: string,
  opts: { name?: string; force?: boolean } = {},
): Promise<{ sent: boolean; recipient?: string; expiresAt?: string; skipped?: string; error?: string }> {
  const cleanEmail = email.trim().toLowerCase()
  if (!EMAIL_RE.test(cleanEmail)) {
    return { sent: false, skipped: 'invalid_email' }
  }
  const state = readAuthState() ?? newState()
  if (state.admin) {
    return { sent: false, skipped: 'already_claimed' }
  }
  if (!opts.force && hasValidWelcomeClaim(state)) {
    return { sent: false, skipped: 'already_sent' }
  }
  const base = publicUrl()
  if (!base) {
    return { sent: false, skipped: 'missing_public_url' }
  }
  if (!isMailConfigured()) {
    return { sent: false, skipped: 'mail_unconfigured' }
  }

  const hosted = isHosted()
  const demo = isDemo()
  const brand = brandName({ hosted, demo })
  const plan = hostedPlan({ hosted, demo })
  const mfaOptional = plan === 'solo'
  const rawToken = randomBytes(32).toString('base64url')
  const now = Date.now()
  const expiresAt = new Date(now + WELCOME_CLAIM_TTL_MS).toISOString()
  const recipientName = (opts.name ?? '').trim()

  const prevClaim = state.welcome_claim
  state.welcome_claim = {
    token_hash: sha256Hex(rawToken),
    email: cleanEmail,
    name: recipientName || null,
    expires_at: expiresAt,
    sent_at: new Date(now).toISOString(),
  }
  writeAuthState(state)

  const claimUrl = `${base}/?claim=${encodeURIComponent(rawToken)}`
  try {
    await sendMail({
      to: cleanEmail,
      subject: `Welcome to ${brand} — claim your workspace`,
      text: buildWelcomeEmailText({
        brand,
        recipientName,
        claimUrl,
        expiresAt,
        mfaOptional,
        mailConfigured: true,
      }),
    })
    console.log(`[revdesk] sent admin welcome email (expires ${expiresAt})`)
    return { sent: true, recipient: cleanEmail, expiresAt }
  } catch (err) {
    const rollback = readAuthState()
    if (rollback) {
      rollback.welcome_claim = prevClaim
      writeAuthState(rollback)
    }
    const message = err instanceof Error ? err.message : 'send failed'
    console.warn(`[revdesk] admin welcome email failed: ${message}`)
    return { sent: false, error: message }
  }
}

export async function maybeSendFirstBootWelcome(): Promise<{
  sent: boolean
  skipped?: string
  error?: string
}> {
  if (!isHosted()) return { sent: false, skipped: 'not_hosted' }
  const adminEmail = process.env.ADMIN_EMAIL?.trim() ?? ''
  if (!adminEmail) return { sent: false, skipped: 'missing_admin_email' }
  return sendWelcomeClaimEmail(adminEmail, {
    name: process.env.ADMIN_NAME?.trim() || '',
    force: false,
  })
}

export async function resendWelcomeEmail(emailOverride?: string): Promise<{
  recipient: string
  expiresAt: string
}> {
  const targetEmail = (emailOverride?.trim() || process.env.ADMIN_EMAIL?.trim() || '').trim()
  if (!EMAIL_RE.test(targetEmail)) {
    throw new Error('Provide --email <addr> or set ADMIN_EMAIL.')
  }
  if (!publicUrl()) {
    throw new Error('PUBLIC_URL must be configured to build a workspace claim link.')
  }
  if (!isMailConfigured()) {
    throw new Error('Email delivery is not configured on this server.')
  }
  const result = await sendWelcomeClaimEmail(targetEmail, {
    name: process.env.ADMIN_NAME?.trim() || '',
    force: true,
  })
  if (!result.sent || !result.recipient || !result.expiresAt) {
    throw new Error(result.error || result.skipped || 'Unable to send welcome email.')
  }
  return { recipient: result.recipient, expiresAt: result.expiresAt }
}

export function resetAdminMfa(): { email: string; mfa_method: MfaMethod } {
  const state = readAuthState()
  if (!state?.admin) {
    throw new Error('No workspace administrator has been configured yet.')
  }
  state.admin.mfa_method = 'none'
  state.admin.totp_secret = null
  state.admin.last_totp_step = null
  state.login_challenge = null
  state.sessions = []
  writeAuthState(state)
  return { email: state.admin.email, mfa_method: state.admin.mfa_method }
}

export function hostedAuthStatus() {
  const hosted = isHosted()
  const demo = isDemo()
  const state = readAuthState()
  return {
    hosted,
    demo,
    plan: hostedPlan({ hosted, demo }),
    brand: brandName({ hosted, demo }),
    auth_path: authStatePath(),
    mail_configured: isMailConfigured(),
    claim_configured: Boolean(process.env.ADMIN_CLAIM_TOKEN?.trim()) || hasValidWelcomeClaim(state),
    welcome_claim_pending: hasValidWelcomeClaim(state),
    admin: state?.admin
      ? {
          email: state.admin.email,
          name: state.admin.name,
          mfa_method: state.admin.mfa_method,
          email_verified: state.admin.email_verified,
          recovery_codes_remaining: state.admin.recovery_hashes.length,
          created_at: state.admin.created_at,
        }
      : null,
    active_sessions: state ? state.sessions.filter((s) => Date.parse(s.expires_at) > Date.now()).length : 0,
  }
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie
  if (!header) return {}
  const out: Record<string, string> = {}
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const val = part.slice(eq + 1).trim()
    if (key) {
      try {
        out[key] = decodeURIComponent(val)
      } catch {
        out[key] = val
      }
    }
  }
  return out
}

function isSecureRequest(req: IncomingMessage): boolean {
  const raw = process.env.COOKIE_SECURE?.trim().toLowerCase()
  if (raw === '1' || raw === 'true') return true
  if (raw === '0' || raw === 'false') return false
  if (process.env.REVDESK_COOKIE_SECURE === '1') return true
  const xfProto = req.headers['x-forwarded-proto']
  const proto = Array.isArray(xfProto) ? xfProto[0] : xfProto
  if (proto && proto.split(',')[0].trim().toLowerCase() === 'https') return true
  return Boolean((req.socket as { encrypted?: boolean }).encrypted)
}

function setSessionCookie(res: ServerResponse, req: IncomingMessage, rawToken: string): void {
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ]
  if (isSecureRequest(req)) attrs.push('Secure')
  res.setHeader('Set-Cookie', attrs.join('; '))
}

function clearSessionCookie(res: ServerResponse, req: IncomingMessage): void {
  const attrs = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ]
  if (isSecureRequest(req)) attrs.push('Secure')
  res.setHeader('Set-Cookie', attrs.join('; '))
}

function verifySameOrigin(req: IncomingMessage): boolean {
  const method = (req.method ?? 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true
  const origin = req.headers.origin
  if (!origin) return true
  let originHost: string
  try {
    originHost = new URL(origin).host.toLowerCase()
  } catch {
    return false
  }
  const xfHost = req.headers['x-forwarded-host']
  const rawHost = Array.isArray(xfHost) ? xfHost[0] : xfHost || req.headers.host
  if (!rawHost) return false
  const targetHost = rawHost.split(',')[0].trim().toLowerCase()
  return Boolean(originHost) && originHost === targetHost
}

function requestBaseUrl(req: IncomingMessage): string {
  const configured = publicUrl()
  if (configured) return configured
  const xfProto = req.headers['x-forwarded-proto']
  const protoRaw = Array.isArray(xfProto) ? xfProto[0] : xfProto
  const proto = protoRaw?.split(',')[0].trim().toLowerCase() || (isSecureRequest(req) ? 'https' : 'http')
  const xfHost = req.headers['x-forwarded-host']
  const hostRaw = Array.isArray(xfHost) ? xfHost[0] : xfHost || req.headers.host
  const host = hostRaw?.split(',')[0].trim() || '127.0.0.1'
  return `${proto}://${host}`
}

function clientIp(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for']
  const first = Array.isArray(xff) ? xff[0] : xff
  if (first) return first.split(',')[0].trim() || 'unknown'
  return req.socket.remoteAddress || 'unknown'
}

function isRateLimited(ip: string): boolean {
  const now = Date.now()
  const recent = (failedAttempts.get(ip) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS)
  if (recent.length) failedAttempts.set(ip, recent)
  else failedAttempts.delete(ip)
  return recent.length >= RATE_MAX_FAILS
}

function recordFailure(ip: string): void {
  const now = Date.now()
  const recent = (failedAttempts.get(ip) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS)
  recent.push(now)
  failedAttempts.set(ip, recent)
}

function clearFailures(ip: string): void {
  failedAttempts.delete(ip)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > 64 * 1024) throw new Error('Request body too large.')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {} as T
  return JSON.parse(raw) as T
}

function activeSessionUser(req: IncomingMessage, state: HostedAuthState | null): AdminRecord | null {
  if (!state?.admin) return null
  const cookies = parseCookies(req)
  const rawToken = cookies[SESSION_COOKIE]
  if (!rawToken) return null
  const tokenHash = sha256Hex(rawToken)
  const now = Date.now()
  const session = state.sessions.find(
    (s) => s.token_hash === tokenHash && Date.parse(s.expires_at) > now && s.email === state.admin?.email,
  )
  return session ? state.admin : null
}

function publicUser(admin: AdminRecord) {
  return { email: admin.email, name: admin.name, role: admin.role }
}

function createSessionRecord(email: string): { rawToken: string; record: SessionRecord } {
  const rawToken = randomBytes(32).toString('hex')
  const now = Date.now()
  return {
    rawToken,
    record: {
      token_hash: sha256Hex(rawToken),
      email,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + SESSION_TTL_MS).toISOString(),
    },
  }
}

function pendingSetupResponse(setupToken: string, pending: PendingSetupRecord, brand: string) {
  if (pending.mfa_method === 'totp' && pending.totp_secret) {
    return {
      setup_token: setupToken,
      email: pending.email,
      name: pending.name,
      mfa_method: 'totp' as const,
      totp_secret: pending.totp_secret,
      otpauth_uri: buildOtpAuthUri(brand, pending.email, pending.totp_secret),
      issuer: brand,
    }
  }
  return {
    setup_token: setupToken,
    email: pending.email,
    name: pending.name,
    mfa_method: pending.mfa_method,
    email_verification: true,
    issuer: brand,
  }
}

export async function handleAuthApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://revdesk.local')
  const pathname = decodeURIComponent(url.pathname)
  if (!pathname.startsWith('/api/auth/')) return false

  const method = (req.method ?? 'GET').toUpperCase()
  const hosted = isHosted()
  const demo = isDemo()
  const brand = brandName({ hosted, demo })
  const plan = hostedPlan({ hosted, demo })
  const mailConfigured = isMailConfigured()

  if (method === 'GET' && pathname === '/api/auth/session') {
    if (!hosted) {
      sendJson(res, 200, {
        hosted: false,
        demo,
        plan,
        brand,
        mail_configured: mailConfigured,
        mfa_optional: false,
        login_mfa_mode: null,
        authenticated: true,
        needs_setup: false,
        claim_configured: false,
        user: null,
      })
      return true
    }
    const state = readAuthState()
    const user = activeSessionUser(req, state)
    sendJson(res, 200, {
      hosted: true,
      demo,
      plan,
      brand,
      mail_configured: mailConfigured,
      mfa_optional: plan === 'solo',
      login_mfa_mode: state?.admin ? state.admin.mfa_method : null,
      authenticated: Boolean(user),
      needs_setup: !state?.admin,
      claim_configured: Boolean(process.env.ADMIN_CLAIM_TOKEN?.trim()) || hasValidWelcomeClaim(state),
      user: user ? publicUser(user) : null,
    })
    return true
  }

  if (!hosted) {
    sendJson(res, 404, { error: 'Hosted authentication is not enabled.' })
    return true
  }

  if (!verifySameOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin request blocked.' })
    return true
  }

  if (method === 'GET' && pathname === '/api/auth/setup/pending') {
    const token = (url.searchParams.get('token') ?? '').trim()
    const state = readAuthState()
    if (!token || !state || state.admin || !state.pending_setup) {
      sendJson(res, 404, { error: 'No pending setup found.' })
      return true
    }
    if (
      Date.parse(state.pending_setup.expires_at) <= Date.now() ||
      !timingSafeEqualHex(sha256Hex(token), state.pending_setup.token_hash)
    ) {
      sendJson(res, 404, { error: 'Setup session expired. Start again.' })
      return true
    }
    sendJson(res, 200, pendingSetupResponse(token, state.pending_setup, brand))
    return true
  }

  if (method === 'POST' && pathname === '/api/auth/setup/begin') {
    const ip = clientIp(req)
    if (isRateLimited(ip)) {
      sendJson(res, 429, { error: 'Too many failed attempts. Try again later.' })
      return true
    }
    let body: {
      claim_token?: string
      email?: string
      password?: string
      name?: string
      mfa_method?: string
    }
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'Invalid request body.' })
      return true
    }
    const state = readAuthState() ?? newState()
    if (state.admin) {
      sendJson(res, 409, { error: 'Workspace administrator is already configured.' })
      return true
    }
    const expectedClaim = process.env.ADMIN_CLAIM_TOKEN?.trim() ?? ''
    const hasWelcome = hasValidWelcomeClaim(state)
    if (!expectedClaim && !hasWelcome) {
      sendJson(res, 503, { error: 'Workspace setup code is not configured.' })
      return true
    }
    const providedClaim = body.claim_token ?? ''
    const envOk = expectedClaim ? verifyClaimToken(providedClaim, expectedClaim) : false
    const welcomeOk = matchesWelcomeClaim(state, providedClaim)
    if (!envOk && !welcomeOk) {
      recordFailure(ip)
      sendJson(res, 403, { error: 'Invalid setup code.' })
      return true
    }

    const email = (body.email ?? '').trim().toLowerCase()
    if (!EMAIL_RE.test(email)) {
      sendJson(res, 400, { error: 'Enter a valid work email address.' })
      return true
    }
    const password = body.password ?? ''
    if (password.length < MIN_PASSWORD_LEN) {
      sendJson(res, 400, { error: `Password must be at least ${MIN_PASSWORD_LEN} characters.` })
      return true
    }
    const requestedMfa = (body.mfa_method ?? 'totp').trim().toLowerCase()
    if (requestedMfa !== 'totp' && requestedMfa !== 'email' && requestedMfa !== 'none') {
      sendJson(res, 400, { error: 'Choose a valid verification method.' })
      return true
    }
    if (requestedMfa === 'none' && plan !== 'solo') {
      sendJson(res, 400, { error: 'Two-factor authentication is required for this workspace.' })
      return true
    }
    if (requestedMfa === 'email' && !mailConfigured) {
      sendJson(res, 400, { error: 'Email delivery is not configured on this server.' })
      return true
    }

    const mfaMethod: MfaMethod = requestedMfa
    const name = (body.name ?? '').trim() || 'Workspace Admin'
    const password_hash = hashPassword(password)
    clearFailures(ip)

    if (mfaMethod === 'none' && !mailConfigured) {
      const admin: AdminRecord = {
        email,
        name,
        role: 'admin',
        password_hash,
        mfa_method: 'none',
        totp_secret: null,
        last_totp_step: null,
        email_verified: false,
        recovery_hashes: [],
        created_at: new Date().toISOString(),
      }
      const session = createSessionRecord(admin.email)
      state.admin = admin
      state.welcome_claim = null
      state.pending_setup = null
      state.sessions.push(session.record)
      writeAuthState(state)
      setSessionCookie(res, req, session.rawToken)
      sendJson(res, 200, {
        completed: true,
        user: publicUser(admin),
        recovery_codes: [],
        mfa_method: 'none',
      })
      return true
    }

    const setupToken = randomBytes(32).toString('base64url')
    const now = Date.now()
    if (mfaMethod === 'totp') {
      const totp_secret = generateTotpSecret()
      state.pending_setup = {
        token_hash: sha256Hex(setupToken),
        email,
        name,
        password_hash,
        mfa_method: 'totp',
        totp_secret,
        email_code_hash: null,
        email_code_expires_at: null,
        expires_at: new Date(now + SETUP_TTL_MS).toISOString(),
      }
      writeAuthState(state)
      sendJson(res, 200, pendingSetupResponse(setupToken, state.pending_setup, brand))
      return true
    }

    const code = generateEmailCode()
    state.pending_setup = {
      token_hash: sha256Hex(setupToken),
      email,
      name,
      password_hash,
      mfa_method: mfaMethod,
      totp_secret: null,
      email_code_hash: hmacHex(state.signing_key, code),
      email_code_expires_at: new Date(now + EMAIL_CODE_TTL_MS).toISOString(),
      expires_at: new Date(now + SETUP_TTL_MS).toISOString(),
    }
    writeAuthState(state)
    try {
      await sendMail({
        to: email,
        subject: `Your ${brand} verification code`,
        text: [
          `Your ${brand} verification code is: ${code}`,
          '',
          'Enter this 6-digit code to finish claiming your workspace. It expires in 10 minutes.',
        ].join('\n'),
      })
    } catch (err) {
      state.pending_setup = null
      writeAuthState(state)
      sendJson(res, 502, {
        error: err instanceof Error ? err.message : 'Unable to send verification email.',
      })
      return true
    }
    sendJson(res, 200, pendingSetupResponse(setupToken, state.pending_setup, brand))
    return true
  }

  if (method === 'POST' && pathname === '/api/auth/setup/complete') {
    let body: { setup_token?: string; totp_code?: string; code?: string }
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'Invalid request body.' })
      return true
    }
    const state = readAuthState()
    if (!state) {
      sendJson(res, 400, { error: 'Setup session expired. Start again.' })
      return true
    }
    if (state.admin) {
      sendJson(res, 409, { error: 'Workspace administrator is already configured.' })
      return true
    }
    const setupToken = (body.setup_token ?? '').trim()
    const pending = state.pending_setup
    if (
      !setupToken ||
      !pending ||
      Date.parse(pending.expires_at) <= Date.now() ||
      !timingSafeEqualHex(sha256Hex(setupToken), pending.token_hash)
    ) {
      sendJson(res, 400, { error: 'Setup session expired. Start again.' })
      return true
    }

    const submitted = (body.code ?? body.totp_code ?? '').trim()
    let lastTotpStep: number | null = null
    let emailVerified = false
    let recovery_codes: string[] = []

    if (pending.mfa_method === 'totp') {
      if (!pending.totp_secret) {
        sendJson(res, 400, { error: 'Setup session expired. Start again.' })
        return true
      }
      const check = verifyTotpCode(pending.totp_secret, submitted)
      if (!check.valid || check.step === null) {
        sendJson(res, 401, { error: 'Invalid 6-digit authenticator code.' })
        return true
      }
      lastTotpStep = check.step
      recovery_codes = generateRecoveryCodes(8)
    } else {
      const codeClean = submitted.replace(/[\s-]+/g, '')
      if (
        !pending.email_code_hash ||
        !pending.email_code_expires_at ||
        Date.parse(pending.email_code_expires_at) <= Date.now() ||
        !/^\d{6}$/.test(codeClean) ||
        !timingSafeEqualHex(hmacHex(state.signing_key, codeClean), pending.email_code_hash)
      ) {
        sendJson(res, 401, { error: 'Invalid or expired 6-digit email code.' })
        return true
      }
      emailVerified = true
      if (pending.mfa_method === 'email') {
        recovery_codes = generateRecoveryCodes(8)
      }
    }

    const admin: AdminRecord = {
      email: pending.email,
      name: pending.name,
      role: 'admin',
      password_hash: pending.password_hash,
      mfa_method: pending.mfa_method,
      totp_secret: pending.totp_secret,
      last_totp_step: lastTotpStep,
      email_verified: emailVerified,
      recovery_hashes: recovery_codes.map((code) => hashRecoveryCode(state.signing_key, code)),
      created_at: new Date().toISOString(),
    }
    const session = createSessionRecord(admin.email)
    state.admin = admin
    state.pending_setup = null
    state.welcome_claim = null
    state.sessions.push(session.record)
    writeAuthState(state)
    setSessionCookie(res, req, session.rawToken)
    sendJson(res, 200, {
      user: publicUser(admin),
      recovery_codes,
      mfa_method: admin.mfa_method,
    })
    return true
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const state = readAuthState()
    if (!state?.admin) {
      sendJson(res, 409, { error: 'Workspace setup is required before signing in.' })
      return true
    }
    const ip = clientIp(req)
    if (isRateLimited(ip)) {
      sendJson(res, 429, { error: 'Too many failed attempts. Try again later.' })
      return true
    }
    let body: { email?: string; password?: string; code?: string; challenge_token?: string }
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'Invalid request body.' })
      return true
    }
    const email = (body.email ?? '').trim().toLowerCase()
    const password = body.password ?? ''
    const code = (body.code ?? '').trim()
    const challengeToken = (body.challenge_token ?? '').trim()
    const admin = state.admin

    const emailOk = email === admin.email
    const passwordOk = verifyPassword(password, admin.password_hash)

    if (!emailOk || !passwordOk) {
      recordFailure(ip)
      sendJson(res, 401, { error: 'Invalid email, password, or verification code.' })
      return true
    }

    if (admin.mfa_method === 'none') {
      clearFailures(ip)
      const session = createSessionRecord(admin.email)
      state.sessions.push(session.record)
      writeAuthState(state)
      setSessionCookie(res, req, session.rawToken)
      sendJson(res, 200, {
        user: publicUser(admin),
        recovery_codes_remaining: admin.recovery_hashes.length,
      })
      return true
    }

    const findRecoveryMatch = (candidate: string): number => {
      if (!candidate) return -1
      const candidateHash = hashRecoveryCode(state.signing_key, candidate)
      return admin.recovery_hashes.findIndex((h) => timingSafeEqualHex(h, candidateHash))
    }

    if (admin.mfa_method === 'email' && !code) {
      if (!mailConfigured) {
        sendJson(res, 503, { error: 'Email delivery is not configured on this server.' })
        return true
      }
      const loginCode = generateEmailCode()
      const nextChallengeToken = randomBytes(24).toString('base64url')
      const now = Date.now()
      state.login_challenge = {
        token_hash: sha256Hex(nextChallengeToken),
        email: admin.email,
        code_hash: hmacHex(state.signing_key, loginCode),
        expires_at: new Date(now + EMAIL_CODE_TTL_MS).toISOString(),
      }
      writeAuthState(state)
      try {
        await sendMail({
          to: admin.email,
          subject: `Your ${brand} sign-in code`,
          text: [
            `Your ${brand} sign-in verification code is: ${loginCode}`,
            '',
            'Enter this 6-digit code to finish signing in. It expires in 10 minutes.',
          ].join('\n'),
        })
      } catch (err) {
        state.login_challenge = null
        writeAuthState(state)
        sendJson(res, 502, {
          error: err instanceof Error ? err.message : 'Unable to send sign-in code.',
        })
        return true
      }
      sendJson(res, 200, {
        challenge_required: true,
        method: 'email',
        challenge_token: nextChallengeToken,
      })
      return true
    }

    let totpStep: number | null = null
    let usedRecoveryIndex = -1
    let emailChallengeMatched = false

    if (admin.mfa_method === 'totp') {
      if (admin.totp_secret) {
        const totp = verifyTotpCode(admin.totp_secret, code, { lastUsedStep: admin.last_totp_step })
        if (totp.valid && totp.step !== null) totpStep = totp.step
      }
      if (totpStep === null) usedRecoveryIndex = findRecoveryMatch(code)
    } else if (admin.mfa_method === 'email') {
      const codeClean = code.replace(/[\s-]+/g, '')
      const challenge = state.login_challenge
      if (
        challenge &&
        challenge.email === admin.email &&
        challengeToken &&
        Date.parse(challenge.expires_at) > Date.now() &&
        timingSafeEqualHex(sha256Hex(challengeToken), challenge.token_hash) &&
        /^\d{6}$/.test(codeClean) &&
        timingSafeEqualHex(hmacHex(state.signing_key, codeClean), challenge.code_hash)
      ) {
        emailChallengeMatched = true
      } else {
        usedRecoveryIndex = findRecoveryMatch(code)
      }
    }

    if (totpStep === null && !emailChallengeMatched && usedRecoveryIndex < 0) {
      recordFailure(ip)
      sendJson(res, 401, { error: 'Invalid email, password, or verification code.' })
      return true
    }

    if (totpStep !== null) {
      admin.last_totp_step = totpStep
    } else if (emailChallengeMatched) {
      state.login_challenge = null
    } else if (usedRecoveryIndex >= 0) {
      admin.recovery_hashes.splice(usedRecoveryIndex, 1)
      state.login_challenge = null
    }

    clearFailures(ip)
    const session = createSessionRecord(admin.email)
    state.sessions.push(session.record)
    writeAuthState(state)
    setSessionCookie(res, req, session.rawToken)
    sendJson(res, 200, {
      user: publicUser(admin),
      recovery_codes_remaining: admin.recovery_hashes.length,
    })
    return true
  }

  if (method === 'POST' && pathname === '/api/auth/password-reset/request') {
    const ip = clientIp(req)
    if (isRateLimited(ip)) {
      sendJson(res, 429, { error: 'Too many failed attempts. Try again later.' })
      return true
    }
    if (!mailConfigured) {
      sendJson(res, 503, { error: 'Email delivery is not configured on this server.' })
      return true
    }
    let body: { email?: string }
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'Invalid request body.' })
      return true
    }
    const email = (body.email ?? '').trim().toLowerCase()
    if (!EMAIL_RE.test(email)) {
      sendJson(res, 400, { error: 'Enter a valid work email address.' })
      return true
    }
    const state = readAuthState()
    if (state?.admin && email === state.admin.email) {
      const rawToken = randomBytes(32).toString('base64url')
      const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString()
      state.password_reset = {
        token_hash: sha256Hex(rawToken),
        email: state.admin.email,
        expires_at: expiresAt,
      }
      writeAuthState(state)
      const resetUrl = `${requestBaseUrl(req)}/?reset=${encodeURIComponent(rawToken)}`
      try {
        await sendMail({
          to: state.admin.email,
          subject: `Reset your ${brand} password`,
          text: [
            `A password reset was requested for your ${brand} administrator account.`,
            '',
            'Open this single-use link to choose a new password:',
            resetUrl,
            '',
            `This link expires in 30 minutes (${expiresAt}). If you did not request this, you can ignore this email.`,
          ].join('\n'),
        })
      } catch (err) {
        state.password_reset = null
        writeAuthState(state)
        sendJson(res, 502, {
          error: err instanceof Error ? err.message : 'Unable to send password reset email.',
        })
        return true
      }
    }
    sendJson(res, 200, { ok: true })
    return true
  }

  if (method === 'POST' && pathname === '/api/auth/password-reset/confirm') {
    let body: { token?: string; password?: string }
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'Invalid request body.' })
      return true
    }
    const token = (body.token ?? '').trim()
    const password = body.password ?? ''
    if (password.length < MIN_PASSWORD_LEN) {
      sendJson(res, 400, { error: `Password must be at least ${MIN_PASSWORD_LEN} characters.` })
      return true
    }
    const state = readAuthState()
    const reset = state?.password_reset
    if (
      !state?.admin ||
      !token ||
      !reset ||
      reset.email !== state.admin.email ||
      Date.parse(reset.expires_at) <= Date.now() ||
      !timingSafeEqualHex(sha256Hex(token), reset.token_hash)
    ) {
      sendJson(res, 400, { error: 'Password reset link is invalid or expired.' })
      return true
    }
    state.admin.password_hash = hashPassword(password)
    state.password_reset = null
    state.login_challenge = null
    state.sessions = []
    writeAuthState(state)
    clearSessionCookie(res, req)
    sendJson(res, 200, { ok: true })
    return true
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const state = readAuthState()
    const rawToken = parseCookies(req)[SESSION_COOKIE]
    if (state && rawToken) {
      const tokenHash = sha256Hex(rawToken)
      const nextSessions = state.sessions.filter((s) => s.token_hash !== tokenHash)
      if (nextSessions.length !== state.sessions.length) {
        state.sessions = nextSessions
        writeAuthState(state)
      }
    }
    clearSessionCookie(res, req)
    sendJson(res, 200, { ok: true })
    return true
  }

  sendJson(res, 404, { error: `No auth route for ${method} ${pathname}` })
  return true
}

export function requireHostedAuth(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isHosted()) return true
  if (!verifySameOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin request blocked.' })
    return false
  }
  const state = readAuthState()
  const user = activeSessionUser(req, state)
  if (!user) {
    sendJson(res, 401, { error: 'Sign in required.', auth_required: true })
    return false
  }
  return true
}
