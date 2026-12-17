// Phase 1 + Phase 2 hosted/container runtime checks (#57, #58):
// 1. chromePdfArgs respects REVDESK_CHROME_NO_SANDBOX.
// 2. bootstrapLibrary initializes blank and demo-seeded git libraries idempotently.
// 3. Hosted auth primitives: Base32, RFC 6238 TOTP, replay rejection, scrypt password hashing.
// 4. Standalone server solo, demo, and hosted auth flows (claim bootstrap, TOTP, cookies,
//    CSRF origin check, logout, recovery login, and persistence across restart).

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  base32Decode,
  base32Encode,
  hashPassword,
  totpCode,
  verifyPassword,
  verifyTotpCode,
} from '../server/auth.ts'
import { bootstrapLibrary } from '../server/config.ts'
import { chromePdfArgs } from '../server/print.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function pass(label: string) {
  console.log(`ok ${label}`)
}

function checkChromeArgs() {
  const prev = process.env.REVDESK_CHROME_NO_SANDBOX
  try {
    delete process.env.REVDESK_CHROME_NO_SANDBOX
    const localArgs = chromePdfArgs('/tmp/out.pdf', '/tmp/in.html', false)
    assert.ok(!localArgs.includes('--no-sandbox'))
    assert.ok(!localArgs.includes('--disable-dev-shm-usage'))
    pass('chromePdfArgs omits container sandbox flags by default')

    process.env.REVDESK_CHROME_NO_SANDBOX = '1'
    const containerArgs = chromePdfArgs('/tmp/out.pdf', '/tmp/in.html', true)
    assert.ok(containerArgs.includes('--no-sandbox'))
    assert.ok(containerArgs.includes('--disable-dev-shm-usage'))
    assert.ok(containerArgs.includes('--virtual-time-budget=20000'))
    pass('chromePdfArgs adds --no-sandbox and --disable-dev-shm-usage when REVDESK_CHROME_NO_SANDBOX=1')
  } finally {
    if (prev === undefined) delete process.env.REVDESK_CHROME_NO_SANDBOX
    else process.env.REVDESK_CHROME_NO_SANDBOX = prev
  }
}

function checkBootstrapLibrary() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'revdesk-bootstrap-'))
  try {
    const blankDir = path.join(tmp, 'blank')
    const first = bootstrapLibrary(blankDir)
    assert.equal(first.initialized, true)
    assert.equal(first.seeded_demo, false)
    assert.ok(existsSync(path.join(blankDir, 'manuals')))
    assert.ok(existsSync(path.join(blankDir, 'control')))
    assert.ok(existsSync(path.join(blankDir, 'artifacts')))
    assert.ok(existsSync(path.join(blankDir, '.revdesk', 'git.yaml')))
    assert.ok(existsSync(path.join(blankDir, '.gitattributes')))
    assert.ok(existsSync(path.join(blankDir, '.git')))
    const rev = spawnSync('git', ['-C', blankDir, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' })
    assert.equal(rev.status, 0)
    pass('bootstrapLibrary initializes a clean git-backed library')

    const second = bootstrapLibrary(blankDir)
    assert.equal(second.initialized, false)
    pass('bootstrapLibrary is idempotent when manuals/ already exists')

    const demoDir = path.join(tmp, 'demo')
    const demo = bootstrapLibrary(demoDir, { demoSource: path.join(root, 'data') })
    assert.equal(demo.initialized, true)
    assert.equal(demo.seeded_demo, true)
    assert.ok(existsSync(path.join(demoDir, 'manuals', 'gom-lep', 'manual.yaml')))
    pass('bootstrapLibrary seeds practice books when demoSource is provided')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

function checkAuthPrimitives() {
  const raw = Buffer.from('12345678901234567890', 'ascii')
  const encoded = base32Encode(raw)
  assert.deepEqual(base32Decode(encoded), raw)
  // RFC 6238 Appendix B SHA-1 test vector at t = 59s -> 94287082 (6 digits: 287082)
  assert.equal(totpCode(encoded, 59_000), '287082')

  const nowMs = 1_700_000_000_000
  const currentCode = totpCode(encoded, nowMs)
  const firstVerify = verifyTotpCode(encoded, currentCode, { nowMs })
  assert.equal(firstVerify.valid, true)
  assert.ok(firstVerify.step !== null)

  const replayVerify = verifyTotpCode(encoded, currentCode, {
    nowMs,
    lastUsedStep: firstVerify.step,
  })
  assert.equal(replayVerify.valid, false)

  const wrongVerify = verifyTotpCode(encoded, '000000', { nowMs })
  assert.equal(wrongVerify.valid, false)

  const nextStepMs = nowMs + 30_000
  const nextCode = totpCode(encoded, nextStepMs)
  const nextVerify = verifyTotpCode(encoded, nextCode, {
    nowMs: nextStepMs,
    lastUsedStep: firstVerify.step,
  })
  assert.equal(nextVerify.valid, true)

  const stored = hashPassword('correct-horse-battery-staple')
  assert.equal(verifyPassword('correct-horse-battery-staple', stored), true)
  assert.equal(verifyPassword('wrong-password-attempt', stored), false)
  pass('auth primitives pass Base32, RFC 6238 TOTP, replay protection, and scrypt verification')
}

async function runStandalone(envExtra: Record<string, string>) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    REVDESK_APP_ROOT: root,
    REVDESK_EXIT_ON_STDIN_CLOSE: '1',
    HOST: '127.0.0.1',
    PORT: '0',
    ...envExtra,
  }
  if (!('REVDESK_HOSTED' in envExtra)) delete env.REVDESK_HOSTED
  if (!('REVDESK_DEMO_MODE' in envExtra)) delete env.REVDESK_DEMO_MODE
  if (!('ADMIN_CLAIM_TOKEN' in envExtra)) delete env.ADMIN_CLAIM_TOKEN

  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', path.join(root, 'server', 'standalone.ts'), '--api-only'],
    {
      cwd: root,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )

  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for REVDESK_LISTENING')), 10_000)
    let stderr = ''
    let stdout = ''
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim()
        if (trimmed.startsWith('REVDESK_LISTENING ')) {
          clearTimeout(timer)
          resolve(trimmed.slice('REVDESK_LISTENING '.length).replace(/\/+$/, ''))
          return
        }
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Server exited early (${code}): ${stderr}`))
    })
  })

  const stop = async () => {
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error('Server did not exit on stdin close'))
      }, 5_000)
      child.on('exit', (exitCode) => {
        clearTimeout(timer)
        resolve(exitCode)
      })
      child.stdin.end()
    })
    assert.equal(code, 0)
  }

  return { url, stop }
}

function extractSessionCookie(setCookie: string | null): string {
  assert.ok(setCookie, 'Expected Set-Cookie header')
  assert.ok(setCookie.includes('HttpOnly'), 'Expected HttpOnly cookie')
  assert.ok(setCookie.includes('SameSite=Lax'), 'Expected SameSite=Lax cookie')
  const match = setCookie.match(/revdesk_session=([^;]+)/)
  assert.ok(match, 'Expected revdesk_session value')
  return `revdesk_session=${match[1]}`
}

async function checkStandaloneRuntime() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'revdesk-runtime-'))
  try {
    // 1. Solo mode stays unauthenticated and branded REVDESK.
    const soloData = path.join(tmp, 'solo-vol')
    bootstrapLibrary(soloData)
    const soloServer = await runStandalone({ REVDESK_DATA: soloData })
    try {
      const sessRes = await fetch(`${soloServer.url}/api/auth/session`)
      assert.equal(sessRes.status, 200)
      const sess = (await sessRes.json()) as {
        hosted: boolean
        demo: boolean
        brand: string
        authenticated: boolean
        needs_setup: boolean
      }
      assert.equal(sess.hosted, false)
      assert.equal(sess.demo, false)
      assert.equal(sess.brand, 'REVDESK')
      assert.equal(sess.authenticated, true)
      assert.equal(sess.needs_setup, false)

      const deskRes = await fetch(`${soloServer.url}/api/desk`)
      assert.equal(deskRes.status, 200)

      const loginRes = await fetch(`${soloServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      assert.equal(loginRes.status, 404)
      pass('solo mode stays no-auth and branded REVDESK')
    } finally {
      await soloServer.stop()
    }

    // 2. Demo mode auto-seeds empty volume with practice books and Ready 4 Manuals brand.
    const demoData = path.join(tmp, 'demo-vol')
    const demoServer = await runStandalone({
      REVDESK_DATA: demoData,
      REVDESK_DEMO_MODE: '1',
    })
    try {
      const headRes = await fetch(`${demoServer.url}/healthz`, { method: 'HEAD' })
      assert.equal(headRes.status, 200)
      const healthRes = await fetch(`${demoServer.url}/healthz`)
      assert.equal(healthRes.status, 200)
      const health = (await healthRes.json()) as { ok: boolean; service: string; version: string; mode: string }
      assert.equal(health.ok, true)
      assert.equal(health.service, 'revdesk')
      assert.ok(health.version.length > 0 && health.version !== '0.0.0')
      assert.equal(health.mode, 'demo')
      pass('GET/HEAD /healthz responds 200 with version and demo mode')

      const demoSess = (await (await fetch(`${demoServer.url}/api/auth/session`)).json()) as {
        hosted: boolean
        demo: boolean
        brand: string
        authenticated: boolean
        needs_setup: boolean
      }
      assert.equal(demoSess.hosted, false)
      assert.equal(demoSess.demo, true)
      assert.equal(demoSess.brand, 'Ready 4 Manuals')
      assert.equal(demoSess.authenticated, true)
      assert.equal(demoSess.needs_setup, false)

      const cfgRes = await fetch(`${demoServer.url}/api/config`)
      const cfg = (await cfgRes.json()) as { demo: boolean; hosted: boolean; brand: string }
      assert.equal(cfg.demo, true)
      assert.equal(cfg.hosted, false)
      assert.equal(cfg.brand, 'Ready 4 Manuals')
      pass('GET /api/config exposes demo=true and Ready 4 Manuals brand in demo mode')

      const deskRes = await fetch(`${demoServer.url}/api/desk`)
      assert.equal(deskRes.status, 200)
      const desk = (await deskRes.json()) as { manuals: Array<{ id: string }> }
      assert.ok(desk.manuals.length >= 2)
      pass('REVDESK_DEMO_MODE=1 auto-bootstraps empty volume with practice manuals')
    } finally {
      await demoServer.stop()
    }

    // 3. Hosted mode: auth wall, one-time ADMIN_CLAIM_TOKEN setup, TOTP 2FA, session cookies, and restart persistence.
    const hostedRoot = path.join(tmp, 'hosted-tenant')
    const hostedData = path.join(hostedRoot, 'library')
    const hostedServer = await runStandalone({
      REVDESK_DATA: hostedData,
      REVDESK_HOSTED: '1',
      ADMIN_CLAIM_TOKEN: 'setup-secret-test-token',
    })
    let recoveryCode = ''
    try {
      const healthRes = await fetch(`${hostedServer.url}/healthz`)
      const health = (await healthRes.json()) as { ok: boolean; mode: string }
      assert.equal(health.ok, true)
      assert.equal(health.mode, 'hosted')
      pass('GET /healthz reports mode=hosted unauthenticated')

      for (const p of ['/api/desk', '/api/config', '/api/doctor']) {
        const res = await fetch(`${hostedServer.url}${p}`)
        assert.equal(res.status, 401, `Expected 401 on ${p} before login`)
      }
      pass('hosted mode blocks /api/desk, /api/config, and /api/doctor with 401 before sign-in')

      const unauthSess = (await (await fetch(`${hostedServer.url}/api/auth/session`)).json()) as {
        hosted: boolean
        brand: string
        authenticated: boolean
        needs_setup: boolean
        claim_configured: boolean
      }
      assert.equal(unauthSess.hosted, true)
      assert.equal(unauthSess.brand, 'Ready 4 Manuals')
      assert.equal(unauthSess.authenticated, false)
      assert.equal(unauthSess.needs_setup, true)
      assert.equal(unauthSess.claim_configured, true)

      const badOriginRes = await fetch(`${hostedServer.url}/api/auth/setup/begin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({
          claim_token: 'setup-secret-test-token',
          email: 'admin@operator.example',
          password: 'correct-horse-battery',
        }),
      })
      assert.equal(badOriginRes.status, 403)

      const badClaimRes = await fetch(`${hostedServer.url}/api/auth/setup/begin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claim_token: 'wrong-token',
          email: 'admin@operator.example',
          password: 'correct-horse-battery',
        }),
      })
      assert.equal(badClaimRes.status, 403)

      const shortPassRes = await fetch(`${hostedServer.url}/api/auth/setup/begin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claim_token: 'setup-secret-test-token',
          email: 'admin@operator.example',
          password: 'short',
        }),
      })
      assert.equal(shortPassRes.status, 400)

      const beginRes = await fetch(`${hostedServer.url}/api/auth/setup/begin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claim_token: 'setup-secret-test-token',
          email: 'admin@operator.example',
          name: 'Chief Pilot',
          password: 'correct-horse-battery',
        }),
      })
      assert.equal(beginRes.status, 200)
      const begin = (await beginRes.json()) as {
        setup_token: string
        totp_secret: string
        otpauth_uri: string
      }
      assert.ok(begin.setup_token.length > 10)
      assert.ok(begin.totp_secret.length >= 16)
      assert.ok(begin.otpauth_uri.includes('Ready%204%20Manuals'))

      const badTotpRes = await fetch(`${hostedServer.url}/api/auth/setup/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setup_token: begin.setup_token, totp_code: '000000' }),
      })
      assert.equal(badTotpRes.status, 401)

      const completeRes = await fetch(`${hostedServer.url}/api/auth/setup/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setup_token: begin.setup_token,
          totp_code: totpCode(begin.totp_secret),
        }),
      })
      assert.equal(completeRes.status, 200)
      const cookie = extractSessionCookie(completeRes.headers.get('set-cookie'))
      const complete = (await completeRes.json()) as {
        user: { email: string; name: string; role: string }
        recovery_codes: string[]
      }
      assert.equal(complete.user.email, 'admin@operator.example')
      assert.equal(complete.recovery_codes.length, 8)
      recoveryCode = complete.recovery_codes[0]

      assert.ok(existsSync(path.join(hostedRoot, '.revdesk-auth', 'auth.json')))
      const gitStatus = spawnSync('git', ['-C', hostedData, 'status', '--porcelain'], { encoding: 'utf8' })
      assert.equal(gitStatus.status, 0)
      assert.equal(gitStatus.stdout.trim(), '')
      pass('admin setup stores auth state outside the git library cleanly')

      const authSess = (await (
        await fetch(`${hostedServer.url}/api/auth/session`, { headers: { Cookie: cookie } })
      ).json()) as { authenticated: boolean; needs_setup: boolean; user: { email: string } | null }
      assert.equal(authSess.authenticated, true)
      assert.equal(authSess.needs_setup, false)
      assert.equal(authSess.user?.email, 'admin@operator.example')

      const cfgRes = await fetch(`${hostedServer.url}/api/config`, { headers: { Cookie: cookie } })
      assert.equal(cfgRes.status, 200)
      const cfg = (await cfgRes.json()) as { hosted: boolean; brand: string }
      assert.equal(cfg.hosted, true)
      assert.equal(cfg.brand, 'Ready 4 Manuals')

      const deskRes = await fetch(`${hostedServer.url}/api/desk`, { headers: { Cookie: cookie } })
      assert.equal(deskRes.status, 200)
      const desk = (await deskRes.json()) as { manuals: unknown[] }
      assert.equal(desk.manuals.length, 0)

      const docRes = await fetch(`${hostedServer.url}/api/doctor`, { headers: { Cookie: cookie } })
      assert.equal(docRes.status, 200)

      const secondBeginRes = await fetch(`${hostedServer.url}/api/auth/setup/begin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claim_token: 'setup-secret-test-token',
          email: 'other@operator.example',
          password: 'another-long-password',
        }),
      })
      assert.equal(secondBeginRes.status, 409)

      const logoutRes = await fetch(`${hostedServer.url}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookie },
      })
      assert.equal(logoutRes.status, 200)
      const postLogoutDesk = await fetch(`${hostedServer.url}/api/desk`, { headers: { Cookie: cookie } })
      assert.equal(postLogoutDesk.status, 401)
      pass('hosted setup, cookie guard, one-time claim lock, and logout work end-to-end')
    } finally {
      await hostedServer.stop()
    }

    // 4. Persistence across restart (ADMIN_CLAIM_TOKEN omitted).
    const restartedServer = await runStandalone({
      REVDESK_DATA: hostedData,
      REVDESK_HOSTED: '1',
    })
    try {
      const sess = (await (await fetch(`${restartedServer.url}/api/auth/session`)).json()) as {
        needs_setup: boolean
        authenticated: boolean
      }
      assert.equal(sess.needs_setup, false)
      assert.equal(sess.authenticated, false)

      const badPassLogin = await fetch(`${restartedServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@operator.example',
          password: 'wrong-password-here',
          code: recoveryCode,
        }),
      })
      assert.equal(badPassLogin.status, 401)

      const badCodeLogin = await fetch(`${restartedServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@operator.example',
          password: 'correct-horse-battery',
          code: '000000',
        }),
      })
      assert.equal(badCodeLogin.status, 401)

      const recoveryLoginRes = await fetch(`${restartedServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@operator.example',
          password: 'correct-horse-battery',
          code: recoveryCode,
        }),
      })
      assert.equal(recoveryLoginRes.status, 200)
      const cookie2 = extractSessionCookie(recoveryLoginRes.headers.get('set-cookie'))
      const loginPayload = (await recoveryLoginRes.json()) as { recovery_codes_remaining: number }
      assert.equal(loginPayload.recovery_codes_remaining, 7)

      const deskRes = await fetch(`${restartedServer.url}/api/desk`, { headers: { Cookie: cookie2 } })
      assert.equal(deskRes.status, 200)

      const replayRecoveryRes = await fetch(`${restartedServer.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@operator.example',
          password: 'correct-horse-battery',
          code: recoveryCode,
        }),
      })
      assert.equal(replayRecoveryRes.status, 401)
      pass('hosted auth persists across restart and enforces single-use recovery codes')
    } finally {
      await restartedServer.stop()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

checkChromeArgs()
checkBootstrapLibrary()
checkAuthPrimitives()
await checkStandaloneRuntime()
console.log('hosted-runtime-check passed')
