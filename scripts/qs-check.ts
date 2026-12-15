// Verification checks for the Quickshell prototype (`quickshell/`):
// 1. Standalone `--api-only` boots without `dist/`, answers `/api/*`, and exits on stdin EOF.
// 2. User-facing QML text strings honor the no-Git-words UI invariant (AGENTS.md §3).
// 3. `qmllint` (when installed) parses every file under `quickshell/` cleanly.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const qmlDir = path.join(root, 'quickshell')

function pass(label: string) {
  console.log(`ok ${label}`)
}

async function checkApiOnlySidecar() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'revdesk-qs-check-'))
  const dataDir = path.join(tmp, 'library')
  cpSync(path.join(root, 'fixtures', 'tiny-gom'), dataDir, { recursive: true })

  try {
    const child = spawn(
      process.execPath,
      [
        '--experimental-strip-types',
        path.join(root, 'server', 'standalone.ts'),
        '--api-only',
        '--port',
        '0',
        '--dist',
        path.join(tmp, 'nonexistent-dist'),
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          REVDESK_APP_ROOT: root,
          REVDESK_DATA: dataDir,
          REVDESK_EXIT_ON_STDIN_CLOSE: '1',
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
    pass('standalone --api-only boots without dist/ and prints REVDESK_LISTENING')

    const deskRes = await fetch(`${url}/api/desk`)
    assert.equal(deskRes.status, 200)
    const desk = (await deskRes.json()) as { manuals: Array<{ id: string }> }
    assert.ok(Array.isArray(desk.manuals) && desk.manuals.length > 0)
    pass('GET /api/desk returns manuals from REVDESK_DATA')

    const doctorRes = await fetch(`${url}/api/doctor`)
    assert.equal(doctorRes.status, 200)
    const doctor = (await doctorRes.json()) as { tools: unknown[] }
    assert.ok(Array.isArray(doctor.tools) && doctor.tools.length === 6)
    pass('GET /api/doctor returns tool report')

    const rootRes = await fetch(`${url}/`)
    assert.equal(rootRes.status, 404)
    pass('GET / returns 404 JSON in --api-only mode')

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error('Server did not exit after stdin close'))
      }, 5_000)
      child.on('exit', (code) => {
        clearTimeout(timer)
        resolve(code)
      })
      child.stdin.end()
    })
    assert.equal(exitCode, 0)
    pass('REVDESK_EXIT_ON_STDIN_CLOSE=1 exits cleanly on stdin EOF')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

function checkNoGitUiCopy() {
  const qmlFiles = readdirSync(qmlDir)
    .filter((f) => f.endsWith('.qml'))
    .sort()
  assert.ok(qmlFiles.length >= 8, `Expected QML files in ${qmlDir}`)

  const forbidden = /\b(branch|branches|commit|commits|tag|tags|push|pushed|merge|merged|repo|repository)\b/i
  const uiStringPattern = /\b(?:text|title|placeholderText)\s*:\s*["']([^"']+)["']/g

  for (const file of qmlFiles) {
    const content = readFileSync(path.join(qmlDir, file), 'utf8')
    for (const match of content.matchAll(uiStringPattern)) {
      const text = match[1] ?? ''
      assert.equal(
        forbidden.test(text),
        false,
        `Forbidden Git word in UI copy (${file}): ${JSON.stringify(text)}`,
      )
    }
  }
  pass(`UI copy invariant clean across ${qmlFiles.length} QML files`)
}

function checkQmlLint() {
  const candidates = ['/usr/lib/qt6/bin/qmllint', 'qmllint', 'qmllint-qt6']
  let bin: string | null = null
  for (const candidate of candidates) {
    if (candidate.startsWith('/')) {
      if (existsSync(candidate)) {
        bin = candidate
        break
      }
    } else {
      const probe = spawnSync('which', [candidate], { encoding: 'utf8' })
      if (probe.status === 0 && probe.stdout.trim()) {
        bin = probe.stdout.trim()
        break
      }
    }
  }

  if (!bin) {
    console.log('skip qmllint (not installed on this machine)')
    return
  }

  const qmlFiles = readdirSync(qmlDir)
    .filter((f) => f.endsWith('.qml'))
    .sort()
    .map((f) => path.join(qmlDir, f))

  const result = spawnSync(
    bin,
    [
      '-I',
      qmlDir,
      '-I',
      '/usr/lib/qt6/qml',
      '--bare',
      // Syntax + import checks; dynamic JSON payloads from XMLHttpRequest are untyped JS objects.
      '--unqualified',
      'disable',
      '--missing-property',
      'disable',
      '--compiler',
      'disable',
      '--unused-imports',
      'warning',
      ...qmlFiles,
    ],
    { encoding: 'utf8' },
  )
  if (result.status !== 0) {
    throw new Error(`qmllint failed:\n${result.stdout}\n${result.stderr}`)
  }
  pass(`qmllint clean across ${qmlFiles.length} QML files`)
}

await checkApiOnlySidecar()
checkNoGitUiCopy()
checkQmlLint()
console.log('\nok qs-check')
