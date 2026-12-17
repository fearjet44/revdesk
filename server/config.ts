import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { RepoError } from './repo.ts'
import { toolPath } from './tools.ts'

/** Desk config. The Config screen edits this file. Not tag grammar (`git.yaml`). */
export type DeskConfig = {
  remote: string
}

export type LibraryInfo = {
  remote: string
  bound: boolean
  solo: boolean
  hosted: boolean
  demo: boolean
  brand: string
  library_root: string
  config_path: string
  cloned: boolean
}

const BOOTSTRAP_GIT_YAML = `enabled: true
discover_parent: false
change_branch: "change/{change_id}"
full_tag: "issued/{abbrev}/{revision}"
tr_tag: "issued/{abbrev}/{parent_revision}-TR/{seq}"
annotated: true
update_ref_on_full_issue: ""
push_on_launch: false
author_name: "Revdesk"
author_email: "revdesk@local"
issue_id: "{abbrev}-{revision}"
`

const BOOTSTRAP_GITATTRIBUTES = `* text=auto eol=lf
*.pdf  binary
*.png  binary
*.jpg  binary
*.gif  binary
*.webp binary
*.ico  binary
*.icns binary
*.eml  -text
control/instruments/** -text
control/correspondence/** -text
`

export type HostedPlan = 'solo' | 'team' | 'demo'

function runtimeFlags(): { hosted: boolean; demo: boolean } {
  return {
    hosted: process.env.REVDESK_HOSTED === '1',
    demo: process.env.REVDESK_DEMO_MODE === '1',
  }
}

export function hostedPlan(flags: { hosted: boolean; demo: boolean } = runtimeFlags()): HostedPlan {
  const raw = process.env.R4M_PLAN?.trim().toLowerCase()
  if (raw === 'solo' || raw === 'team' || raw === 'demo') return raw
  if (flags.demo) return 'demo'
  if (flags.hosted) return 'team'
  return 'solo'
}

export function publicUrl(): string {
  return process.env.PUBLIC_URL?.trim().replace(/\/+$/, '') || ''
}

export function brandName(flags: { hosted: boolean; demo: boolean } = runtimeFlags()): string {
  const custom = process.env.REVDESK_BRAND?.trim()
  if (custom) return custom
  return flags.hosted || flags.demo ? 'Ready 4 Manuals' : 'REVDESK'
}

const EMPTY: DeskConfig = { remote: '' }

export function userConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  if (!xdg && process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'revdesk', 'config.yaml')
  }
  return path.join(xdg || path.join(os.homedir(), '.config'), 'revdesk', 'config.yaml')
}

export function sampleConfigPath(appRoot: string): string {
  return path.join(appRoot, 'data', '.revdesk', 'config.yaml')
}

export function loadDeskConfig(appRoot?: string): DeskConfig {
  const user = userConfigPath()
  if (existsSync(user)) return parseConfigFile(user)
  if (appRoot) {
    const sample = sampleConfigPath(appRoot)
    if (existsSync(sample)) return parseConfigFile(sample)
  }
  return { ...EMPTY }
}

export function saveDeskConfig(cfg: DeskConfig): string {
  const file = userConfigPath()
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, dumpConfig(cfg))
  return file
}

export function dumpConfig(cfg: DeskConfig): string {
  const remote = cfg.remote.trim()
  return [
    '# Revdesk desk config. The Config screen edits this file.',
    '# Empty remote = this checkout’s data/ library (solo, no account).',
    '# Paste a manuals-library URL to bind a remote (dummy, then company).',
    '',
    `remote: ${yamlScalar(remote)}`,
    '',
  ].join('\n')
}

export function defaultClonePath(remote: string): string {
  const xdg = process.env.XDG_DATA_HOME?.trim()
  if (!xdg && process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(local, 'revdesk', 'libraries', slugRemote(remote))
  }
  return path.join(xdg || path.join(os.homedir(), '.local', 'share'), 'revdesk', 'libraries', slugRemote(remote))
}

export function resolveLibraryRoot(appRoot: string): string {
  if (process.env.REVDESK_DATA?.trim()) return path.resolve(process.env.REVDESK_DATA)
  const cfg = loadDeskConfig(appRoot)
  if (!cfg.remote) return path.join(appRoot, 'data')
  return ensureClone(cfg.remote)
}

export function libraryInfo(appRoot: string): LibraryInfo {
  const cfg = loadDeskConfig(appRoot)
  const flags = runtimeFlags()
  const brand = brandName(flags)
  const user = userConfigPath()
  const config_path = existsSync(user) ? user : sampleConfigPath(appRoot)
  if (process.env.REVDESK_DATA?.trim()) {
    const library_root = path.resolve(process.env.REVDESK_DATA)
    return {
      remote: cfg.remote,
      bound: Boolean(cfg.remote),
      solo: false,
      ...flags,
      brand,
      library_root,
      config_path,
      cloned: existsSync(path.join(library_root, '.git')),
    }
  }
  if (!cfg.remote) {
    return {
      remote: '',
      bound: false,
      solo: true,
      ...flags,
      brand,
      library_root: path.join(appRoot, 'data'),
      config_path,
      cloned: false,
    }
  }
  const dest = defaultClonePath(cfg.remote)
  return {
    remote: cfg.remote,
    bound: true,
    solo: false,
    ...flags,
    brand,
    library_root: dest,
    config_path,
    cloned: existsSync(path.join(dest, '.git')),
  }
}

export function bindRemote(remote: string): LibraryInfo {
  const url = remote.trim()
  const flags = runtimeFlags()
  const brand = brandName(flags)
  const file = saveDeskConfig({ remote: url })
  if (!url) {
    return {
      remote: '',
      bound: false,
      solo: true,
      ...flags,
      brand,
      library_root: '',
      config_path: file,
      cloned: false,
    }
  }
  const library_root = ensureClone(url)
  return {
    remote: url,
    bound: true,
    solo: false,
    ...flags,
    brand,
    library_root,
    config_path: file,
    cloned: true,
  }
}

/**
 * Initialize an empty library directory (e.g. a freshly mounted hosted persistent volume).
 * Idempotent: returns early when `manuals/` already exists. When `demoSource` is provided,
 * copies the public practice books so a demo workspace starts populated.
 */
export function bootstrapLibrary(
  dataRoot: string,
  opts: { demoSource?: string } = {},
): { initialized: boolean; seeded_demo: boolean } {
  const root = path.resolve(dataRoot)
  if (existsSync(path.join(root, 'manuals'))) {
    return { initialized: false, seeded_demo: false }
  }
  mkdirSync(root, { recursive: true })
  let seeded_demo = false
  if (opts.demoSource && existsSync(path.join(opts.demoSource, 'manuals'))) {
    for (const sub of ['manuals', 'control', 'artifacts', '.revdesk']) {
      const src = path.join(opts.demoSource, sub)
      if (existsSync(src)) cpSync(src, path.join(root, sub), { recursive: true })
    }
    seeded_demo = true
  }
  for (const sub of ['manuals', 'control', 'artifacts', '.revdesk']) {
    mkdirSync(path.join(root, sub), { recursive: true })
  }
  if (!existsSync(path.join(root, '.revdesk', 'git.yaml'))) {
    writeFileSync(path.join(root, '.revdesk', 'git.yaml'), BOOTSTRAP_GIT_YAML)
  }
  if (!existsSync(path.join(root, '.gitattributes'))) {
    writeFileSync(path.join(root, '.gitattributes'), BOOTSTRAP_GITATTRIBUTES)
  }
  if (!existsSync(path.join(root, '.git'))) {
    const git = toolPath('git')
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Revdesk',
      GIT_AUTHOR_EMAIL: 'revdesk@local',
      GIT_COMMITTER_NAME: 'Revdesk',
      GIT_COMMITTER_EMAIL: 'revdesk@local',
    }
    const run = (args: string[]) =>
      spawnSync(git, args, { cwd: root, encoding: 'utf8', windowsHide: true, env })
    const init = run(['init', '-b', 'main'])
    if (init.status === 0) {
      run(['add', '-A'])
      run(['commit', '-m', seeded_demo ? 'Seed demo practice library' : 'Initialize library'])
    }
  }
  return { initialized: true, seeded_demo }
}

export function ensureClone(remote: string): string {
  const dest = defaultClonePath(remote)
  if (existsSync(path.join(dest, '.git'))) return dest
  if (existsSync(dest)) {
    throw new RepoError(5, `Library path ${dest} exists and is not a manuals checkout.`)
  }
  mkdirSync(path.dirname(dest), { recursive: true })
  const result = spawnSync(toolPath('git'), ['clone', '--config', 'core.autocrlf=false', remote, dest], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  if (result.status !== 0) {
    const text = (result.stderr || result.stdout).trim() || 'git clone failed'
    throw new RepoError(5, `Could not open the manuals library: ${text}`)
  }
  return dest
}

function parseConfigFile(file: string): DeskConfig {
  const raw = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown> | null
  if (!raw || typeof raw !== 'object') return { ...EMPTY }
  if (typeof raw.remote === 'string') return { remote: raw.remote.trim() }
  if (raw.remote && typeof raw.remote === 'object') {
    const url = (raw.remote as Record<string, unknown>).url
    return { remote: typeof url === 'string' ? url.trim() : '' }
  }
  return { ...EMPTY }
}

function slugRemote(remote: string): string {
  const cleaned = remote.trim().replace(/\.git$/i, '')
  const hosted = cleaned.match(/(?:github\.com|gitlab\.com)[:/]([^/]+)\/([^/]+)$/i)
  if (hosted) return `${hosted[1]}-${hosted[2]}`
  return cleaned
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'library'
}

function yamlScalar(value: string): string {
  if (!value) return '""'
  if (/^https?:\/\//.test(value) || /^git@/.test(value)) return value
  if (/[:#{}[\],&*?!'"]|^\s|\s$/.test(value)) return JSON.stringify(value)
  return value
}
