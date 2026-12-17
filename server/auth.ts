import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { brandName, userConfigPath } from './config.ts'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const SESSION_COOKIE = 'revdesk_session'
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60
const MAX_SESSIONS = 20
const SETUP_TTL_MS = 15 * 60 * 1000
const RATE_WINDOW_MS = 15 * 60 * 1000
const RATE_MAX_FAILS = 10
const MIN_PASSWORD_LEN = 12
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type AdminRecord = {
  email: string
  name: string
  role: 'admin'
  password_hash: string
  totp_secret: string
  last_totp_step: number | null
  recovery_hashes: string[]
  created_at: string
}

type SessionRecord = {
  token_hash: string
  email: string
  created_at: string
  expires_at: string
}

type HostedAuthState = {
  version: 1
  signing_key: string
  admin: AdminRecord | null
  sessions: SessionRecord[]
}

type PendingSetupPayload = {
  email: string
  name: string
  password_hash: string
  totp_secret: string
  exp: number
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
      admin: raw.admin ?? null,
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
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

function signSetupToken(signingKey: string, payload: PendingSetupPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const mac = createHmac('sha256', signingKey).update(encoded).digest('hex')
  return `${encoded}.${mac}`
}

function verifySetupToken(signingKey: string, token: string): PendingSetupPayload | null {
  const dot = token.indexOf('.')
  if (dot <= 0) return null
  const encoded = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  if (!sig) return null
  const expected = createHmac('sha256', signingKey).update(encoded).digest('hex')
  const sigBuf = Buffer.from(sig, 'utf8')
  const expBuf = Buffer.from(expected, 'utf8')
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<PendingSetupPayload>
    if (
      !parsed ||
      typeof parsed.email !== 'string' ||
      typeof parsed.name !== 'string' ||
      typeof parsed.password_hash !== 'string' ||
      typeof parsed.totp_secret !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (Date.now() > parsed.exp) return null
    return parsed as PendingSetupPayload
  } catch {
    return null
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

export async function handleAuthApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://revdesk.local').pathname)
  if (!pathname.startsWith('/api/auth/')) return false

  const method = (req.method ?? 'GET').toUpperCase()
  const hosted = isHosted()
  const demo = isDemo()
  const brand = brandName({ hosted, demo })

  if (method === 'GET' && pathname === '/api/auth/session') {
    if (!hosted) {
      sendJson(res, 200, {
        hosted: false,
        demo,
        brand,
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
      brand,
      authenticated: Boolean(user),
      needs_setup: !state?.admin,
      claim_configured: Boolean(process.env.ADMIN_CLAIM_TOKEN?.trim()),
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

  if (method === 'POST' && pathname === '/api/auth/setup/begin') {
    const ip = clientIp(req)
    if (isRateLimited(ip)) {
      sendJson(res, 429, { error: 'Too many failed attempts. Try again later.' })
      return true
    }
    let body: { claim_token?: string; email?: string; password?: string; name?: string }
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
    if (!expectedClaim) {
      sendJson(res, 503, { error: 'Workspace setup code is not configured.' })
      return true
    }
    if (!verifyClaimToken(body.claim_token ?? '', expectedClaim)) {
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
    const name = (body.name ?? '').trim() || 'Chief Pilot'
    const totp_secret = generateTotpSecret()
    const password_hash = hashPassword(password)
    if (!existsSync(authStatePath())) {
      writeAuthState(state)
    }
    clearFailures(ip)
    const setup_token = signSetupToken(state.signing_key, {
      email,
      name,
      password_hash,
      totp_secret,
      exp: Date.now() + SETUP_TTL_MS,
    })
    sendJson(res, 200, {
      setup_token,
      email,
      name,
      totp_secret,
      otpauth_uri: buildOtpAuthUri(brand, email, totp_secret),
      issuer: brand,
    })
    return true
  }

  if (method === 'POST' && pathname === '/api/auth/setup/complete') {
    let body: { setup_token?: string; totp_code?: string }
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
    const pending = verifySetupToken(state.signing_key, (body.setup_token ?? '').trim())
    if (!pending) {
      sendJson(res, 400, { error: 'Setup session expired. Start again.' })
      return true
    }
    const check = verifyTotpCode(pending.totp_secret, body.totp_code ?? '')
    if (!check.valid || check.step === null) {
      sendJson(res, 401, { error: 'Invalid 6-digit authenticator code.' })
      return true
    }
    const recovery_codes = generateRecoveryCodes(8)
    const admin: AdminRecord = {
      email: pending.email,
      name: pending.name,
      role: 'admin',
      password_hash: pending.password_hash,
      totp_secret: pending.totp_secret,
      last_totp_step: check.step,
      recovery_hashes: recovery_codes.map((code) => hashRecoveryCode(state.signing_key, code)),
      created_at: new Date().toISOString(),
    }
    const session = createSessionRecord(admin.email)
    state.admin = admin
    state.sessions.push(session.record)
    writeAuthState(state)
    setSessionCookie(res, req, session.rawToken)
    sendJson(res, 200, {
      user: publicUser(admin),
      recovery_codes,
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
    let body: { email?: string; password?: string; code?: string }
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'Invalid request body.' })
      return true
    }
    const email = (body.email ?? '').trim().toLowerCase()
    const password = body.password ?? ''
    const code = (body.code ?? '').trim()
    const admin = state.admin

    const emailOk = email === admin.email
    const passwordOk = verifyPassword(password, admin.password_hash)

    let totpStep: number | null = null
    let usedRecoveryIndex = -1
    if (emailOk && passwordOk) {
      const totp = verifyTotpCode(admin.totp_secret, code, { lastUsedStep: admin.last_totp_step })
      if (totp.valid && totp.step !== null) {
        totpStep = totp.step
      } else {
        const candidateHash = hashRecoveryCode(state.signing_key, code)
        const candidateBuf = Buffer.from(candidateHash, 'utf8')
        usedRecoveryIndex = admin.recovery_hashes.findIndex((h) => {
          const buf = Buffer.from(h, 'utf8')
          return buf.length === candidateBuf.length && timingSafeEqual(buf, candidateBuf)
        })
      }
    }

    if (!emailOk || !passwordOk || (totpStep === null && usedRecoveryIndex < 0)) {
      recordFailure(ip)
      sendJson(res, 401, { error: 'Invalid email, password, or verification code.' })
      return true
    }

    if (totpStep !== null) {
      admin.last_totp_step = totpStep
    } else if (usedRecoveryIndex >= 0) {
      admin.recovery_hashes.splice(usedRecoveryIndex, 1)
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
