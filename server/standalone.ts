// Revdesk without Vite: built UI (`dist/`) + `/api/*` + `/healthz` on one port.
// External shells, standalone launchers, or hosted single-tenant containers run this.
// Same handler as the dev plugin, so same API.
//
//   node --experimental-strip-types server/standalone.ts [--host 127.0.0.1] [--port 0] [--dist dist] [--api-only]
//
// Env: REVDESK_APP_ROOT (repo or bundle resources), REVDESK_DATA (library),
// HOST (default 127.0.0.1), PORT (default 0), REVDESK_HOSTED=1, REVDESK_DEMO_MODE=1,
// ADMIN_CLAIM_TOKEN, ADMIN_EMAIL, ADMIN_NAME, R4M_PLAN, PUBLIC_URL, COOKIE_SECURE,
// MAIL_PROVIDER, MAIL_FROM, SMTP_*, POSTMARK_*, RESEND_API_KEY, REVDESK_MAIL_SINK,
// REVDESK_BRAND, REVDESK_AUTH_DIR, REVDESK_COOKIE_SECURE,
// REVDESK_EXIT_ON_STDIN_CLOSE=1 (sidecar mode).
// Prints one line `REVDESK_LISTENING <url>` once bound.

import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maybeSendFirstBootWelcome } from './auth.ts'
import { bootstrapLibrary, resolveLibraryRoot } from './config.ts'
import { createApiHandler } from './plugin.ts'
import { doctor } from './tools.ts'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function readAppVersion(appRoot: string): string {
  try {
    const pkg = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version?: string }
    return pkg.version?.trim() || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const appRoot = path.resolve(
  process.env.REVDESK_APP_ROOT?.trim() || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'),
)
const apiOnly = process.argv.includes('--api-only')
const distDir = path.resolve(appRoot, arg('dist') ?? 'dist')
const host = arg('host') ?? process.env.HOST?.trim() ?? '127.0.0.1'
const portRaw = arg('port') ?? process.env.PORT?.trim() ?? '0'
const port = Number(portRaw)
const hosted = process.env.REVDESK_HOSTED === '1'
const demo = process.env.REVDESK_DEMO_MODE === '1'
const appVersion = readAppVersion(appRoot)

if (process.env.REVDESK_DATA?.trim() && (hosted || demo || process.env.REVDESK_BOOTSTRAP === '1')) {
  const dataRoot = resolveLibraryRoot(appRoot)
  try {
    bootstrapLibrary(dataRoot, {
      demoSource: demo ? path.join(appRoot, 'data') : undefined,
    })
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code === 'EACCES' || code === 'EPERM') {
      console.error(
        `revdesk: cannot write to ${dataRoot} (${code}). Fix volume ownership once (e.g. \`chown -R node:node ${path.dirname(dataRoot)}\`) and run ops commands as \`node\`, not \`root\`.`,
      )
      process.exit(1)
    }
    throw err
  }
}
if (hosted) {
  void maybeSendFirstBootWelcome().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'unknown error'
    console.warn(`[revdesk] first-boot welcome check failed: ${msg}`)
  })
}

const startupDoctor = doctor()
const api = createApiHandler(appRoot)

if (!apiOnly && !existsSync(path.join(distDir, 'index.html'))) {
  console.error(`revdesk: no built UI at ${distDir} (run \`npm run build\`).`)
  process.exit(1)
}

function sendFile(res: ServerResponse, file: string): void {
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
  })
  createReadStream(file).pipe(res)
}

const server = createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://revdesk.local').pathname)
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/healthz') {
    const body = JSON.stringify({
      ok: true,
      service: 'revdesk',
      version: appVersion,
      mode: hosted ? 'hosted' : demo ? 'demo' : 'solo',
      tools_ok: startupDoctor.ok,
    })
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
    return
  }
  if (await api(req, res)) return
  if (apiOnly) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'Not found (API-only mode).' }))
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }
  const file = path.join(distDir, path.normalize(pathname))
  if (file.startsWith(distDir + path.sep) && existsSync(file) && statSync(file).isFile()) {
    sendFile(res, file)
    return
  }
  // Client-side route (react-router): hand back the shell.
  sendFile(res, path.join(distDir, 'index.html'))
})

server.listen(port, host, () => {
  const address = server.address()
  const bound = typeof address === 'object' && address ? address.port : port
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host
  console.log(`REVDESK_LISTENING http://${displayHost}:${bound}/`)
})

// In sidecar mode, exit cleanly when the parent process closes stdin.
if (process.env.REVDESK_EXIT_ON_STDIN_CLOSE === '1') {
  process.stdin.on('end', () => process.exit(0))
  process.stdin.resume()
}
