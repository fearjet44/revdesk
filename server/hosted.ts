import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { authStatePath, hostedAuthStatus, resolveAuthDir } from './auth.ts'
import { bootstrapLibrary } from './config.ts'
import { findGitRoot, gitStatus, loadGitConfig, tagOk } from './git.ts'
import { applyIngest, type IngestApplyResult } from './ingest.ts'
import { Repo, RepoError } from './repo.ts'
import { toolPath } from './tools.ts'

export type HostedCheckStatus = 'ok' | 'fail' | 'warn'

export type HostedVerifyCheck = {
  name: string
  status: HostedCheckStatus
  message: string
  details?: string[]
}

export type HostedVerifyReport = {
  ok: boolean
  data_root: string
  auth_dir: string
  volume_root: string
  expected_uid: number | null
  expected_gid: number | null
  running_uid: number | null
  running_gid: number | null
  manuals: number
  admin_claimed: boolean
  checks: HostedVerifyCheck[]
}

export type VerifyHostedOptions = {
  dataRoot: string
  authDir?: string
  expectedUid?: number
  expectedGid?: number
}

export type StageHostedOptions = {
  file: string
  dataRoot: string
  replace?: boolean
  acceptGaps?: boolean
  allowClaimed?: boolean
  expectedUid?: number
  expectedGid?: number
}

export type StageHostedResult = {
  bootstrapped: boolean
  ingest: IngestApplyResult
  verify: HostedVerifyReport
}

const REQUIRED_SUBDIRS = ['manuals', 'control', 'artifacts', '.revdesk'] as const
const MAX_REPORTED_PATHS = 25

function isPosix(): boolean {
  return process.platform !== 'win32' && typeof process.getuid === 'function'
}

function canonicalPath(target: string): string {
  const abs = path.resolve(target)
  try {
    return realpathSync(abs)
  } catch {
    return abs
  }
}

function isSameOrInside(candidate: string, container: string): boolean {
  const rel = path.relative(container, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined
  if (!/^\d+$/.test(raw.trim())) {
    throw new RepoError(2, `Expected a non-negative integer id, got: ${raw}`)
  }
  return Number.parseInt(raw.trim(), 10)
}

function statOwner(target: string): { uid: number; gid: number } | null {
  try {
    const st = lstatSync(target)
    return { uid: st.uid, gid: st.gid }
  } catch {
    return null
  }
}

function resolveExpectedIds(
  dataRoot: string,
  volumeRoot: string,
  runningUid: number | null,
  runningGid: number | null,
  opts: VerifyHostedOptions,
): { uid: number | null; gid: number | null } {
  if (runningUid === null || runningGid === null) return { uid: null, gid: null }
  const envUid = parseOptionalInt(process.env.REVDESK_EXPECTED_UID)
  const envGid = parseOptionalInt(process.env.REVDESK_EXPECTED_GID)
  let uid: number | null = opts.expectedUid ?? envUid ?? null
  let gid: number | null = opts.expectedGid ?? envGid ?? null

  if (uid === null) {
    if (runningUid !== 0) {
      uid = runningUid
    } else {
      const fromData = statOwner(dataRoot)
      const fromVol = statOwner(volumeRoot)
      if (fromData && fromData.uid !== 0) uid = fromData.uid
      else if (fromVol && fromVol.uid !== 0) uid = fromVol.uid
    }
  }
  if (gid === null) {
    if (runningGid !== 0) {
      gid = runningGid
    } else {
      const fromData = statOwner(dataRoot)
      const fromVol = statOwner(volumeRoot)
      if (fromData && fromData.gid !== 0) gid = fromData.gid
      else if (fromVol && fromVol.gid !== 0) gid = fromVol.gid
    }
  }
  return { uid, gid }
}

/**
 * Pure policy check for refusing root-executed mutations on a hosted or non-root-owned library.
 */
export function isRootWriteBlocked(
  euid: number | null,
  opts: { hosted: boolean; demo: boolean; targetOwnerUid: number | null },
): boolean {
  if (euid !== 0) return false
  if (opts.hosted || opts.demo) return true
  if (opts.targetOwnerUid !== null && opts.targetOwnerUid !== 0) return true
  return false
}

/**
 * Refuse state-mutating CLI commands when invoked as root (uid 0) on a hosted workspace
 * or a non-root-owned library directory, so ops runs never leave root-owned files that
 * crash-loop the `node` container user.
 */
export function assertNotRootForWrite(targetPath: string, commandLabel: string): void {
  if (!isPosix()) return
  const euid = typeof process.geteuid === 'function' ? process.geteuid() : process.getuid!()
  if (euid !== 0) return
  const abs = path.resolve(targetPath)
  const owner = statOwner(abs) ?? statOwner(path.dirname(abs))
  const hosted = process.env.REVDESK_HOSTED === '1'
  const demo = process.env.REVDESK_DEMO_MODE === '1'
  if (!isRootWriteBlocked(euid, { hosted, demo, targetOwnerUid: owner?.uid ?? null })) return
  throw new RepoError(
    4,
    `Refusing to run \`revdesk ${commandLabel}\` as root (uid 0): it can leave root-owned files in ${abs} and crash-loop the node container user. Re-run as node: su -s /bin/sh node -c 'revdesk ${commandLabel} ...'`,
  )
}

function checkAuthIsolation(dataRoot: string, authDir: string): HostedVerifyCheck {
  const dataReal = canonicalPath(dataRoot)
  const authReal = canonicalPath(authDir)
  const problems: string[] = []

  if (isSameOrInside(authReal, dataReal)) {
    problems.push(`REVDESK_AUTH_DIR (${authReal}) must be outside REVDESK_DATA (${dataReal})`)
  }
  if (isSameOrInside(dataReal, authReal)) {
    problems.push(`REVDESK_DATA (${dataReal}) must not be inside REVDESK_AUTH_DIR (${authReal})`)
  }
  if (existsSync(path.join(dataReal, '.revdesk-auth'))) {
    problems.push(`Found stray .revdesk-auth directory inside ${dataReal}`)
  }
  if (existsSync(path.join(dataReal, 'auth.json'))) {
    problems.push(`Found stray auth.json inside ${dataReal}`)
  }
  if (existsSync(path.join(dataReal, '.git'))) {
    const tracked = spawnSync(toolPath('git'), ['ls-files', '--', '.revdesk-auth', 'auth.json', '*.revdesk-auth'], {
      cwd: dataReal,
      encoding: 'utf8',
      windowsHide: true,
    })
    if (tracked.status === 0 && tracked.stdout.trim()) {
      for (const line of tracked.stdout.trim().split('\n')) {
        problems.push(`Auth file tracked in library git history: ${line}`)
      }
    }
  }

  if (problems.length) {
    return {
      name: 'auth_isolation',
      status: 'fail',
      message: 'Hosted auth state is not isolated from the manuals library.',
      details: problems,
    }
  }
  return {
    name: 'auth_isolation',
    status: 'ok',
    message: `Auth directory (${authDir}) is isolated outside ${dataRoot}.`,
  }
}

function checkDataLayout(dataRoot: string, runningUid: number | null): HostedVerifyCheck {
  if (!existsSync(dataRoot)) {
    return { name: 'data_layout', status: 'fail', message: `Library directory does not exist: ${dataRoot}` }
  }
  const st = lstatSync(dataRoot)
  if (!st.isDirectory()) {
    return { name: 'data_layout', status: 'fail', message: `Library path is not a directory: ${dataRoot}` }
  }
  const missing: string[] = []
  for (const sub of REQUIRED_SUBDIRS) {
    if (!existsSync(path.join(dataRoot, sub))) missing.push(sub)
  }
  for (const file of [path.join('.revdesk', 'git.yaml'), '.gitattributes']) {
    if (!existsSync(path.join(dataRoot, file))) missing.push(file)
  }
  if (missing.length) {
    return {
      name: 'data_layout',
      status: 'fail',
      message: `Missing required library entries in ${dataRoot}.`,
      details: missing,
    }
  }
  if (runningUid !== 0) {
    try {
      accessSync(dataRoot, constants.R_OK | constants.W_OK | constants.X_OK)
    } catch {
      return {
        name: 'data_layout',
        status: 'fail',
        message: `Library directory is not readable/writable by the current user: ${dataRoot}`,
      }
    }
  }
  return { name: 'data_layout', status: 'ok', message: 'Required library directories and metadata are present.' }
}

function checkOwnership(
  dataRoot: string,
  authDir: string,
  volumeRoot: string,
  expectedUid: number | null,
  expectedGid: number | null,
): HostedVerifyCheck {
  if (!isPosix()) {
    return { name: 'ownership', status: 'ok', message: 'POSIX ownership check skipped on this platform.' }
  }

  const mismatches: string[] = []
  let scanned = 0
  let overflow = 0

  const record = (entryPath: string, uid: number, gid: number) => {
    const label = `${entryPath} (uid=${uid}, gid=${gid})`
    if (mismatches.length < MAX_REPORTED_PATHS) mismatches.push(label)
    else overflow += 1
  }

  const inspect = (entryPath: string) => {
    let st
    try {
      st = lstatSync(entryPath)
    } catch {
      return
    }
    scanned += 1
    const badRoot = st.uid === 0
    const badUid = expectedUid !== null && st.uid !== expectedUid
    const badGid = expectedGid !== null && st.gid !== expectedGid
    if (badRoot || badUid || badGid) record(entryPath, st.uid, st.gid)
  }

  const walk = (dir: string) => {
    if (!existsSync(dir)) return
    inspect(dir)
    let st
    try {
      st = lstatSync(dir)
    } catch {
      return
    }
    if (!st.isDirectory()) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else inspect(full)
    }
  }

  // Check shared volume mount point itself (e.g. /data) without walking unrelated siblings like /tmp.
  const sharedParent =
    path.resolve(path.dirname(authDir)) === path.resolve(volumeRoot) &&
    path.resolve(volumeRoot) !== path.resolve(os.tmpdir()) &&
    path.resolve(volumeRoot) !== path.parse(path.resolve(volumeRoot)).root
  if (sharedParent && existsSync(volumeRoot)) {
    inspect(volumeRoot)
  }

  walk(dataRoot)
  if (existsSync(authDir)) walk(authDir)

  if (mismatches.length) {
    const target =
      expectedUid !== null && expectedGid !== null
        ? `expected uid=${expectedUid}, gid=${expectedGid}`
        : 'root-owned entries are not allowed (pass --uid/--gid or run as node)'
    const details = overflow > 0 ? [...mismatches, `… and ${overflow} more`] : mismatches
    return {
      name: 'ownership',
      status: 'fail',
      message: `Found ${mismatches.length + overflow} path(s) with unexpected ownership (${target}).`,
      details,
    }
  }

  if (expectedUid === null || expectedGid === null) {
    return {
      name: 'ownership',
      status: 'fail',
      message: 'Could not infer expected non-root owner while running as root; pass --uid and --gid.',
    }
  }

  return {
    name: 'ownership',
    status: 'ok',
    message: `All ${scanned} scanned path(s) are owned by uid=${expectedUid}, gid=${expectedGid}.`,
  }
}

function checkAuthPermissions(authDir: string): HostedVerifyCheck {
  if (!isPosix() || !existsSync(authDir)) {
    return { name: 'auth_permissions', status: 'ok', message: 'Auth directory not created yet.' }
  }
  const problems: string[] = []
  const dirMode = lstatSync(authDir).mode & 0o777
  if ((dirMode & 0o077) !== 0) {
    problems.push(`${authDir} has mode ${dirMode.toString(8).padStart(4, '0')} (expected 0700 or stricter)`)
  }
  const file = path.join(authDir, 'auth.json')
  if (existsSync(file)) {
    const fileMode = lstatSync(file).mode & 0o777
    if ((fileMode & 0o077) !== 0) {
      problems.push(`${file} has mode ${fileMode.toString(8).padStart(4, '0')} (expected 0600 or stricter)`)
    }
  }
  if (problems.length) {
    return {
      name: 'auth_permissions',
      status: 'fail',
      message: 'Auth directory or auth.json is accessible to group/other users.',
      details: problems,
    }
  }
  return { name: 'auth_permissions', status: 'ok', message: 'Auth directory and state file permissions are restricted.' }
}

function checkAuthState(authDir: string): { check: HostedVerifyCheck; claimed: boolean } {
  const file = path.join(authDir, 'auth.json')
  if (!existsSync(file)) {
    return {
      claimed: false,
      check: { name: 'auth_state', status: 'ok', message: 'Auth state not created yet; workspace is unclaimed.' },
    }
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      version?: unknown
      signing_key?: unknown
      admin?: { email?: unknown } | null
    }
    if (!raw || raw.version !== 1 || typeof raw.signing_key !== 'string' || !raw.signing_key) {
      return {
        claimed: false,
        check: { name: 'auth_state', status: 'fail', message: `Auth state file is malformed: ${file}` },
      }
    }
    const claimed = Boolean(raw.admin && typeof raw.admin.email === 'string' && raw.admin.email)
    return {
      claimed,
      check: {
        name: 'auth_state',
        status: 'ok',
        message: claimed ? 'Auth state is valid (admin seat claimed).' : 'Auth state is valid (admin seat unclaimed).',
      },
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unreadable'
    return {
      claimed: false,
      check: { name: 'auth_state', status: 'fail', message: `Unable to read auth state (${file}): ${msg}` },
    }
  }
}

function checkGitIntegrity(dataRoot: string, adminClaimed: boolean): HostedVerifyCheck {
  if (!existsSync(dataRoot)) {
    return { name: 'git_integrity', status: 'fail', message: `Library directory missing: ${dataRoot}` }
  }
  const cfg = loadGitConfig(dataRoot)
  if (!cfg.enabled) {
    return {
      name: 'git_integrity',
      status: 'fail',
      message: '.revdesk/git.yaml has enabled: false; hosted libraries require git enabled.',
    }
  }
  const gitRoot = findGitRoot(dataRoot, false)
  if (!gitRoot) {
    return {
      name: 'git_integrity',
      status: 'fail',
      message: `No .git directory at ${dataRoot}; initialize with bootstrap or \`revdesk hosted stage\`.`,
    }
  }
  const git = toolPath('git')
  const run = (args: string[]) =>
    spawnSync(git, args, {
      cwd: dataRoot,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })

  const head = run(['rev-parse', '--verify', 'HEAD'])
  if (head.status !== 0) {
    return {
      name: 'git_integrity',
      status: 'fail',
      message: 'Git HEAD is missing or unreadable.',
      details: [(head.stderr || head.stdout).trim()].filter(Boolean),
    }
  }

  const fsck = run(['fsck', '--no-dangling', '--full'])
  if (fsck.status !== 0) {
    return {
      name: 'git_integrity',
      status: 'fail',
      message: 'git fsck reported repository integrity errors.',
      details: (fsck.stderr || fsck.stdout).trim().split('\n').filter(Boolean).slice(0, MAX_REPORTED_PATHS),
    }
  }

  let status
  try {
    status = gitStatus(dataRoot)
  } catch (err) {
    return {
      name: 'git_integrity',
      status: 'fail',
      message: `git status failed: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  if (status.disallowed.length) {
    return {
      name: 'git_integrity',
      status: 'fail',
      message: 'Found uncommitted files outside manuals/, control/, artifacts/, .revdesk/.',
      details: status.disallowed.slice(0, MAX_REPORTED_PATHS),
    }
  }

  // Verify issued/ tags without moving or fixing them.
  const badTags: string[] = []
  try {
    const repo = new Repo(dataRoot)
    for (const issue of repo.listIssues()) {
      if (issue.git_skipped) continue
      if (!tagOk(dataRoot, issue.git_tag, issue.source_commit)) {
        badTags.push(`${issue.id}: tag ${issue.git_tag || '(missing)'} does not match ${issue.source_commit ?? 'null'}`)
      }
    }
  } catch {
    // library_readable check reports repo load failures separately.
  }
  if (badTags.length) {
    return {
      name: 'git_integrity',
      status: 'fail',
      message: 'One or more issued/ tags do not match their recorded source commit.',
      details: badTags,
    }
  }

  if (status.dirty.length) {
    return {
      name: 'git_integrity',
      status: adminClaimed ? 'warn' : 'fail',
      message: adminClaimed
        ? `${status.dirty.length} uncommitted file(s) in claimed workspace.`
        : `${status.dirty.length} uncommitted file(s) in unclaimed workspace; stage via \`revdesk hosted stage\`.`,
      details: status.dirty.slice(0, MAX_REPORTED_PATHS),
    }
  }

  return {
    name: 'git_integrity',
    status: 'ok',
    message: `Git repository is clean and intact (HEAD ${head.stdout.trim().slice(0, 7)}).`,
  }
}

function checkLibraryReadable(dataRoot: string): { check: HostedVerifyCheck; manuals: number } {
  if (!existsSync(path.join(dataRoot, 'manuals'))) {
    return {
      manuals: 0,
      check: { name: 'library_readable', status: 'fail', message: 'manuals/ directory missing.' },
    }
  }
  try {
    const repo = new Repo(dataRoot)
    const manuals = repo.listManuals()
    const summary = manuals.length ? manuals.map((m) => m.id).join(', ') : '(none yet)'
    return {
      manuals: manuals.length,
      check: {
        name: 'library_readable',
        status: 'ok',
        message: `Loaded ${manuals.length} manual(s): ${summary}.`,
      },
    }
  } catch (err) {
    return {
      manuals: 0,
      check: {
        name: 'library_readable',
        status: 'fail',
        message: `Failed to load manuals library: ${err instanceof Error ? err.message : String(err)}`,
      },
    }
  }
}

export function verifyHostedWorkspace(opts: VerifyHostedOptions): HostedVerifyReport {
  const dataRoot = path.resolve(opts.dataRoot)
  const volumeRoot = path.dirname(dataRoot)
  const authDir = opts.authDir ? path.resolve(opts.authDir) : resolveAuthDirForData(dataRoot)
  const runningUid = isPosix() ? process.getuid!() : null
  const runningGid = isPosix() ? process.getgid!() : null
  const expected = resolveExpectedIds(dataRoot, volumeRoot, runningUid, runningGid, opts)

  const checks: HostedVerifyCheck[] = []

  if (runningUid === 0) {
    checks.push({
      name: 'runtime_user',
      status: 'warn',
      message: 'Running verify as root (uid 0). Read-only checks are allowed; always run mutating commands as node.',
    })
  } else if (runningUid !== null) {
    checks.push({
      name: 'runtime_user',
      status: 'ok',
      message: `Running as non-root uid=${runningUid}, gid=${runningGid}.`,
    })
  }

  checks.push(checkAuthIsolation(dataRoot, authDir))
  checks.push(checkDataLayout(dataRoot, runningUid))
  checks.push(checkOwnership(dataRoot, authDir, volumeRoot, expected.uid, expected.gid))
  checks.push(checkAuthPermissions(authDir))
  const authState = checkAuthState(authDir)
  checks.push(authState.check)
  checks.push(checkGitIntegrity(dataRoot, authState.claimed))
  const lib = checkLibraryReadable(dataRoot)
  checks.push(lib.check)

  return {
    ok: checks.every((c) => c.status !== 'fail'),
    data_root: dataRoot,
    auth_dir: authDir,
    volume_root: volumeRoot,
    expected_uid: expected.uid,
    expected_gid: expected.gid,
    running_uid: runningUid,
    running_gid: runningGid,
    manuals: lib.manuals,
    admin_claimed: authState.claimed,
    checks,
  }
}

function resolveAuthDirForData(dataRoot: string): string {
  const prev = process.env.REVDESK_DATA
  process.env.REVDESK_DATA = dataRoot
  try {
    return resolveAuthDir()
  } finally {
    if (prev === undefined) delete process.env.REVDESK_DATA
    else process.env.REVDESK_DATA = prev
  }
}

export async function stageHostedManual(opts: StageHostedOptions): Promise<StageHostedResult> {
  const dataRoot = path.resolve(opts.dataRoot)
  assertNotRootForWrite(dataRoot, 'hosted stage')

  if (process.env.REVDESK_DEMO_MODE === '1') {
    throw new RepoError(4, 'Cannot stage an operator manual into a demo workspace (REVDESK_DEMO_MODE=1).')
  }

  const file = path.resolve(opts.file)
  if (!existsSync(file) || !lstatSync(file).isFile()) {
    throw new RepoError(3, `Manual source file not found: ${file}`)
  }

  const authDir = resolveAuthDirForData(dataRoot)
  const isolation = checkAuthIsolation(dataRoot, authDir)
  if (isolation.status === 'fail') {
    throw new RepoError(2, `${isolation.message} ${(isolation.details ?? []).join('; ')}`.trim())
  }

  const prevData = process.env.REVDESK_DATA
  process.env.REVDESK_DATA = dataRoot
  try {
    const status = hostedAuthStatus()
    if (status.admin && !opts.allowClaimed) {
      throw new RepoError(
        4,
        `Workspace admin (${status.admin.email}) has already claimed this tenant. Pass --allow-claimed only for intentional post-claim staging.`,
      )
    }
    // Touch authStatePath only via read above; do not create auth.json during staging.
    void authStatePath()
  } finally {
    if (prevData === undefined) delete process.env.REVDESK_DATA
    else process.env.REVDESK_DATA = prevData
  }

  const boot = bootstrapLibrary(dataRoot)
  const ingest = await applyIngest(
    {
      file,
      bodies: 'source',
      replace: Boolean(opts.replace),
      accept_gaps: Boolean(opts.acceptGaps),
    },
    dataRoot,
  )

  const verify = verifyHostedWorkspace({
    dataRoot,
    authDir,
    expectedUid: opts.expectedUid,
    expectedGid: opts.expectedGid,
  })

  return {
    bootstrapped: boot.initialized,
    ingest,
    verify,
  }
}
