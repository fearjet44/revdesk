// Phase 1 hosted/container runtime checks (#57):
// 1. chromePdfArgs respects REVDESK_CHROME_NO_SANDBOX.
// 2. bootstrapLibrary initializes blank and demo-seeded git libraries idempotently.
// 3. standalone server honors HOST/PORT env vars, serves GET/HEAD /healthz,
//    auto-bootstraps empty REVDESK_DATA in hosted and demo modes, and reports mode on /api/config.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

async function runStandalone(envExtra: Record<string, string>) {
  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', path.join(root, 'server', 'standalone.ts'), '--api-only'],
    {
      cwd: root,
      env: {
        ...process.env,
        REVDESK_APP_ROOT: root,
        REVDESK_EXIT_ON_STDIN_CLOSE: '1',
        HOST: '127.0.0.1',
        PORT: '0',
        ...envExtra,
      },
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

async function checkStandaloneRuntime() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'revdesk-runtime-'))
  try {
    // 1. Demo mode auto-seeds empty volume with practice books.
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

      const cfgRes = await fetch(`${demoServer.url}/api/config`)
      const cfg = (await cfgRes.json()) as { demo: boolean; hosted: boolean }
      assert.equal(cfg.demo, true)
      assert.equal(cfg.hosted, false)
      pass('GET /api/config exposes demo=true in demo mode')

      const deskRes = await fetch(`${demoServer.url}/api/desk`)
      const desk = (await deskRes.json()) as { manuals: Array<{ id: string }> }
      assert.ok(desk.manuals.length >= 2)
      pass('REVDESK_DEMO_MODE=1 auto-bootstraps empty volume with practice manuals')
    } finally {
      await demoServer.stop()
    }

    // 2. Hosted mode auto-bootstraps a clean empty library.
    const hostedData = path.join(tmp, 'hosted-vol')
    const hostedServer = await runStandalone({
      REVDESK_DATA: hostedData,
      REVDESK_HOSTED: '1',
    })
    try {
      const healthRes = await fetch(`${hostedServer.url}/healthz`)
      const health = (await healthRes.json()) as { ok: boolean; mode: string }
      assert.equal(health.ok, true)
      assert.equal(health.mode, 'hosted')
      pass('GET /healthz reports mode=hosted when REVDESK_HOSTED=1')

      const cfgRes = await fetch(`${hostedServer.url}/api/config`)
      const cfg = (await cfgRes.json()) as { demo: boolean; hosted: boolean }
      assert.equal(cfg.hosted, true)
      assert.equal(cfg.demo, false)
      pass('GET /api/config exposes hosted=true in hosted mode')

      const deskRes = await fetch(`${hostedServer.url}/api/desk`)
      const desk = (await deskRes.json()) as { manuals: unknown[] }
      assert.equal(desk.manuals.length, 0)
      pass('REVDESK_HOSTED=1 auto-bootstraps an empty tenant volume cleanly')
    } finally {
      await hostedServer.stop()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

checkChromeArgs()
checkBootstrapLibrary()
await checkStandaloneRuntime()
console.log('hosted-runtime-check passed')
