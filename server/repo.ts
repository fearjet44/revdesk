import { createHash, randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { figureResolver } from './figures.ts'
import {
  applyLaunchToLedger,
  formatPageRev,
  formatRevNumber,
  leafSlots,
  ledgerOnDisk,
  lepRows,
  parseLedger,
  seedLedger,
  type BookLedger,
} from './ledger.ts'
import { renderIssuedPdf } from './print.ts'
import {
  hydrateManagedSection,
  inferManagedKind,
  inferStart,
  leafFromSection,
  managedOpenError,
} from './managed.ts'
import { formatWriteMark, parseWriteMark, snapshotMarkLine } from './marks.ts'
import { DEFAULT_THEME, parseTheme, type DocTheme } from './theme.ts'
import { lineDiff } from './diff.ts'
import { readLibraryText } from './tools.ts'
import {
  GitAdapterError,
  REVIEW_NOTES_REF,
  changeBranchName,
  changeBranchTip,
  fullTagName,
  gitStatus,
  loadGitConfig,
  preflightLaunch,
  readReviewNotes,
  snapshotLaunch,
  snapshotReview,
  startChangeBranch,
  syncLibrary,
  tagOk,
  toGitPath,
  trTagName,
  writeReviewNotes,
} from './git.ts'
import type { GitStatusInfo, SyncResult } from './git.ts'
import type {
  ChangeAction,
  ChangePreview,
  ChangeReasonMeta,
  ChangeRecord,
  ChangeStatus,
  ControlClass,
  CorrespondenceKind,
  CorrespondenceRecord,
  CrewFinding,
  DeskPayload,
  Frontmatter,
  InstrumentAuthority,
  InstrumentRecord,
  InstrumentType,
  IssueRecord,
  IssueSection,
  LaunchedStatus,
  ManualDetail,
  ManualPagination,
  ManualRecord,
  PackageKind,
  QueryStatus,
  ReviewComment,
  SectionFile,
  SectionReview,
  SectionSummary,
  TouchAction,
  TouchedSection,
  TrRecord,
} from './types.ts'

const AUTHOR = 'Chief Pilot'
const TR_ONE_SECTION = 'A temporary revision touches one section.'
const PLACEHOLDER_ARTIFACT_SHA =
  '0000000000000000000000000000000000000000000000000000000000000000'

const TOUCH_ACTIONS = new Set<TouchAction>(['amend', 'add', 'delete'])
const CONTROL_CLASSES = new Set<ControlClass>([
  'faa-approved',
  'faa-accepted',
  'third-party',
  'internal',
])
const TR_AUTHORITIES = new Set(['chief-pilot', 'ae', 'ceo', 'do'])

const OPEN_STATUSES = new Set<ChangeStatus>([
  'draft',
  'review',
  'approved',
  'approval-requested',
  'ready-to-launch',
  'edit',
])

const REVIEWER_STATUSES = new Set<ChangeStatus>([
  'review',
  'approved',
  'approval-requested',
  'ready-to-launch',
])

const POST_REVIEW = new Set<ChangeStatus>(['approved', 'approval-requested', 'ready-to-launch'])

/** Exit codes per Slice 2: 2 validation, 3 not found, 4 not allowed, 5 pipeline */
export class RepoError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export class Repo {
  readonly root: string
  constructor(root: string) {
    this.root = root
  }

  abs(...parts: string[]): string {
    return path.join(this.root, ...parts)
  }

  desk(): DeskPayload {
    return {
      manuals: this.listManuals(),
      changes: this.listChanges(),
      issues: this.listIssues(),
      trs: this.listTrs(),
    }
  }

  listManuals(): ManualRecord[] {
    const dir = this.abs('manuals')
    if (!existsSync(dir)) return []
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => this.readManual(entry.name))
      .sort((a, b) => a.abbrev.localeCompare(b.abbrev))
  }

  readTheme(id: string): DocTheme {
    const file = this.abs('manuals', id, 'theme.yaml')
    if (!existsSync(file)) return DEFAULT_THEME
    try {
      return parseTheme(readLibraryText(file))
    } catch {
      return DEFAULT_THEME
    }
  }

  readManual(id: string): ManualRecord {
    const file = this.abs('manuals', id, 'manual.yaml')
    if (!existsSync(file)) throw new RepoError(3, `Manual ${id} not found.`)
    const raw = parseYaml(readLibraryText(file)) as Record<string, unknown>
    const control_class = normalizeControlClass(raw)
    const abbrev = String(raw.abbrev ?? id.toUpperCase())
    const current = normalizeCurrentIssued(raw.current_issued, abbrev)
    const next =
      typeof raw.next_revision === 'number'
        ? raw.next_revision
        : current
          ? parseIssueRevision(current) + 1
          : 1
    return {
      id: String(raw.id ?? id),
      title: String(raw.title ?? id),
      abbrev,
      control_class,
      control: controlClassLabel(control_class),
      owner: String(raw.owner ?? 'Chief Pilot'),
      authority: String(raw.authority ?? defaultAuthority(control_class)),
      instrument_required: raw.instrument_required !== false,
      current_issued: current,
      next_revision: next,
      effective: raw.effective == null ? null : String(raw.effective),
      pagination: parsePagination(raw.pagination),
      lep_slots: Array.isArray(raw.lep_slots) ? raw.lep_slots.map((slot) => String(slot)) : [],
    }
  }

  writeManual(manual: ManualRecord): void {
    const file = this.abs('manuals', manual.id, 'manual.yaml')
    const existing = existsSync(file)
      ? ((parseYaml(readLibraryText(file)) as Record<string, unknown> | null) ?? {})
      : {}
    const known = {
      id: manual.id,
      title: manual.title,
      abbrev: manual.abbrev,
      control_class: manual.control_class,
      owner: manual.owner,
      authority: manual.authority,
      instrument_required: manual.instrument_required,
      current_issued: manual.current_issued,
      next_revision: manual.next_revision,
      effective: manual.effective,
    }
    const reserved = new Set([...Object.keys(known), 'control'])
    const extras: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(existing)) {
      if (!reserved.has(key)) extras[key] = value
    }
    const pagination = manual.pagination ?? extras.pagination
    const lep_slots = manual.lep_slots?.length ? manual.lep_slots : extras.lep_slots
    delete extras.pagination
    delete extras.lep_slots
    writeFileSync(
      file,
      dumpYaml({
        ...known,
        ...(pagination ? { pagination } : {}),
        ...(Array.isArray(lep_slots) && lep_slots.length ? { lep_slots } : {}),
        ...extras,
      }),
    )
  }

  getManual(id: string): ManualDetail {
    const manual = this.readManual(id)
    return { ...manual, sections: this.listSections(id) }
  }

  listSections(manualId: string): SectionSummary[] {
    const dir = this.abs('manuals', manualId, 'sections')
    if (!existsSync(dir)) return []
    const open = this.openLocks(manualId)
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md') && !name.startsWith('.'))
      .sort()
      .map((filename) => {
        const relPath = `manuals/${manualId}/sections/${filename}`
        const meta = this.readFrontmatter(this.abs(relPath))
        const managed = inferManagedKind(meta.title, meta.managed)
        return {
          id: meta.id,
          title: meta.title,
          rev_last_changed: meta.rev_last_changed,
          path: relPath,
          filename,
          open_change: open.get(meta.id) ?? null,
          managed,
          lep_start: meta.lep_start ?? inferStart(meta),
        }
      })
  }

  findSection(manualId: string, sectionId: string): SectionSummary {
    const section = this.listSections(manualId).find((item) => item.id === sectionId)
    if (!section) throw new RepoError(3, `Section ${sectionId} is not in ${manualId}.`)
    return section
  }

  issuedBook(id: string): { manual: ManualDetail; theme: DocTheme; files: SectionFile[]; ledger: BookLedger } {
    const manual = this.getManual(id)
    const ledger = this.readLedger(id)
    return {
      manual,
      theme: this.readTheme(id),
      files: manual.sections.map((section) => this.hydrateSection(this.readSection(section.path), manual, ledger)),
      ledger,
    }
  }

  issuedSection(manualId: string, sectionId: string) {
    const manual = this.getManual(manualId)
    const section = this.findSection(manualId, sectionId)
    const ledger = this.readLedger(manualId)
    return {
      ...this.hydrateSection(this.readSection(section.path), manual, ledger),
      theme: this.readTheme(manualId),
      manual,
      section,
      pages: leafSlots(ledger, sectionId).map((page) => ({
        slot: page.slot,
        rev: formatPageRev(page.rev_page),
        dagger: page.dagger,
      })),
    }
  }

  readLedger(id: string): BookLedger {
    const fallback = seedLedger(this.readManual(id), this.listSections(id))
    const file = this.abs('manuals', id, 'ledger.yaml')
    if (!existsSync(file)) return fallback
    try {
      return parseLedger(parseYaml(readLibraryText(file)), fallback)
    } catch {
      return fallback
    }
  }

  writeLedger(id: string, ledger: BookLedger): void {
    mkdirSync(this.abs('manuals', id), { recursive: true })
    writeFileSync(this.abs('manuals', id, 'ledger.yaml'), dumpYaml(ledgerOnDisk(ledger)))
  }

  crewSection(issueId: string, sectionId: string) {
    const issue = this.readIssue(issueId)
    if (!issue.sections.some((item) => item.id === sectionId)) {
      throw new RepoError(3, `Section ${sectionId} is not on ${issueId}.`)
    }
    return {
      ...this.issuedSection(issue.manual, sectionId),
      issue,
      findings: this.listFindings(issueId, sectionId),
      can_find: true,
    }
  }

  listFindings(issueId: string, sectionId?: string): CrewFinding[] {
    this.readIssue(issueId)
    const dir = this.abs('control', 'findings', issueId)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => name.endsWith('.yaml') && !name.startsWith('.'))
      .map((name) => parseYaml(readLibraryText(path.join(dir, name))) as CrewFinding)
      .filter((row) => (sectionId ? row.section === sectionId : true))
      .sort((a, b) => b.at.localeCompare(a.at))
  }

  findingsForManual(manualId: string, sectionId: string): CrewFinding[] {
    const manual = this.readManual(manualId)
    if (!manual.current_issued) return []
    return this.listFindings(manual.current_issued, sectionId)
  }

  addFinding(issueId: string, sectionId: string, body: string): CrewFinding {
    const issue = this.readIssue(issueId)
    if (!issue.sections.some((item) => item.id === sectionId)) {
      throw new RepoError(3, `Section ${sectionId} is not on ${issueId}.`)
    }
    const text = body.trim()
    if (!text) throw new RepoError(2, 'Finding body is required.')
    const finding: CrewFinding = {
      id: `cf-${randomBytes(4).toString('hex')}`,
      issue: issueId,
      manual: issue.manual,
      section: sectionId,
      author: AUTHOR,
      at: nowIso(),
      body: text,
      status: 'open',
    }
    const dir = this.abs('control', 'findings', issueId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${finding.id}.yaml`), dumpYaml(finding))
    return finding
  }

  readSection(relPath: string): SectionFile {
    const abs = this.abs(relPath)
    if (!existsSync(abs)) throw new RepoError(3, `Section ${relPath} not found.`)
    const markdown = readLibraryText(abs)
    const { meta, body } = splitFrontmatter(markdown)
    return { path: relPath, meta, markdown, body }
  }

  writeSection(relPath: string, markdown: string): SectionFile {
    const abs = this.abs(relPath)
    mkdirSync(path.dirname(abs), { recursive: true })
    const normalized = ensureTrailingNewline(markdown)
    splitFrontmatter(normalized)
    writeFileSync(abs, normalized)
    return this.readSection(relPath)
  }

  listChanges(): ChangeRecord[] {
    const dir = this.abs('control', 'changes')
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => /^CHG-.+\.yaml$/.test(name) && !name.startsWith('.'))
      .map((name) => this.readChange(name.replace(/\.yaml$/, '')))
      .sort((a, b) => b.id.localeCompare(a.id))
  }

  readChange(id: string): ChangeRecord {
    const file = this.abs('control', 'changes', `${id}.yaml`)
    if (!existsSync(file)) throw new RepoError(3, `Change ${id} not found.`)
    const raw = parseYaml(readLibraryText(file)) as Record<string, unknown>
    const { reason, reason_meta } = normalizeReason(raw.reason as string | ChangeReasonMeta)
    const touched = ((raw.touched as Array<Record<string, string>>) ?? []).map((item) => {
      const workingMeta = existsSync(this.abs(item.working))
        ? this.readFrontmatter(this.abs(item.working))
        : { id: item.id, title: item.id, rev_last_changed: '' }
      return {
        id: item.id,
        title: workingMeta.title,
        source: item.source,
        working: item.working,
        action: (item.action as TouchAction) || 'amend',
        mark: item.mark || undefined,
        mark_note: item.mark_note || undefined,
      }
    })
    return {
      id: String(raw.id),
      manual: String(raw.manual),
      status: normalizeChangeStatus(String(raw.status)),
      kind: inferPackageKind(raw.kind, raw.launch_kind),
      title: String(raw.title),
      reason,
      reason_meta,
      created: String(raw.created),
      author: String(raw.author ?? AUTHOR),
      target_revision: raw.target_revision == null ? null : String(raw.target_revision),
      supersedes: raw.supersedes == null ? null : String(raw.supersedes),
      instrument: (raw.instrument as InstrumentRecord | null | undefined) ?? null,
      correspondence: this.hydrateCorrespondence(raw.correspondence),
      launch_kind: (raw.launch_kind as ChangeRecord['launch_kind']) ?? null,
      launch_id: raw.launch_id == null ? null : String(raw.launch_id),
      touched,
      history: (raw.history as ChangeRecord['history']) ?? [],
    }
  }

  writeChange(change: ChangeRecord): void {
    const onDisk: Record<string, unknown> = {
      id: change.id,
      manual: change.manual,
      status: change.status,
      kind: change.kind,
      title: change.title,
      reason: change.reason_meta ?? change.reason,
      created: change.created,
      author: change.author,
      target_revision: change.target_revision,
      supersedes: change.supersedes ?? null,
      instrument: change.instrument ?? null,
      correspondence: correspondenceOnDisk(change.correspondence),
      launch_kind: change.launch_kind ?? null,
      launch_id: change.launch_id ?? null,
      touched: change.touched.map(({ id, source, working, action, mark, mark_note }) => ({
        id,
        source,
        working,
        action,
        ...(mark ? { mark, mark_note: mark_note || undefined } : {}),
      })),
      history: change.history,
    }
    mkdirSync(this.abs('control', 'changes'), { recursive: true })
    writeFileSync(this.abs('control', 'changes', `${change.id}.yaml`), dumpYaml(onDisk))
  }

  startChange(input: {
    manual: string
    title: string
    reason?: string
    reasonType?: string
    reasonRef?: string
    kind?: string
    sectionIds?: string[]
    supersedes?: string
  }): ChangeRecord {
    const title = input.title.trim()
    if (!title) throw new RepoError(2, 'A change title is required.')

    const reasonInput = resolveReasonInput(input)
    if (!reasonInput) {
      throw new RepoError(2, 'A reason for issue is required (--reason-type/--ref or reason text).')
    }
    const { reason, reason_meta } = normalizeReason(reasonInput)
    const manual = this.getManual(input.manual)

    if (input.supersedes) {
      const parent = this.readIssue(input.supersedes)
      if (parent.state !== 'launched') {
        throw new RepoError(2, `${input.supersedes} is not a launched full revision.`)
      }
      if (parent.manual !== manual.id) {
        throw new RepoError(2, `${input.supersedes} is not a revision of ${manual.id}.`)
      }
    }

    const kind = parsePackageKind(input.kind)
    const sectionIds = input.sectionIds ?? []
    assertKindTouches(kind, sectionIds.length)
    const locks = this.openLocks(manual.id)
    const selected: SectionSummary[] = []
    for (const sectionId of sectionIds) {
      const section = manual.sections.find((item) => item.id === sectionId)
      if (!section) throw new RepoError(2, `Section ${sectionId} is not in ${manual.abbrev}.`)
      if (section.managed) throw new RepoError(2, managedOpenError(section.title))
      const holder = locks.get(section.id)
      if (holder) throw new RepoError(2, `${section.title} is already on ${holder}.`)
      selected.push(section)
    }

    const id = this.nextChangeId()
    const workingDir = `control/working/${id}`
    mkdirSync(this.abs(workingDir), { recursive: true })

    const touched: TouchedSection[] = selected.map((section) => {
      const working = `${workingDir}/${section.filename}`
      copyFileSync(this.abs(section.path), this.abs(working))
      return { id: section.id, title: section.title, source: section.path, working, action: 'amend' }
    })

    const change: ChangeRecord = {
      id,
      manual: manual.id,
      status: 'draft',
      kind,
      title,
      reason,
      reason_meta,
      created: todayDate(),
      author: AUTHOR,
      target_revision: null,
      supersedes: input.supersedes ?? null,
      instrument: null,
      correspondence: null,
      launch_kind: null,
      launch_id: null,
      touched,
      history: [
        {
          at: nowIso(),
          action: 'created',
          note: input.supersedes
            ? `Opened to supersede ${input.supersedes}`
            : touched.length
              ? `Opened against ${touched.map((item) => item.title).join(', ')}`
              : 'Opened with no sections yet',
        },
      ],
    }
    this.writeChange(change)
    try {
      startChangeBranch(this.root, id, this.lastIssuedGitRef(manual))
    } catch (error) {
      throwGit(error)
    }
    return this.readChange(id)
  }

  touchChange(changeId: string, sectionId: string, action: TouchAction = 'amend'): ChangeRecord {
    if (!TOUCH_ACTIONS.has(action)) throw new RepoError(2, `Unknown touch action ${action}.`)
    if (action !== 'amend') {
      throw new RepoError(2, `Touch action ${action} is not implemented yet; use amend.`)
    }

    const change = this.readChange(changeId)
    if (!OPEN_STATUSES.has(change.status) || change.status === 'ready-to-launch') {
      if (change.status === 'launched' || change.status === 'withdrawn') {
        throw new RepoError(2, `${changeId} is ${change.status}; touch requires an open draft/edit/review.`)
      }
    }
    if (change.status === 'ready-to-launch' || change.status === 'approval-requested') {
      throw new RepoError(
        2,
        `${changeId} is ${change.status}; return-to-edit before touching sections.`,
      )
    }
    if (!['draft', 'edit', 'review', 'approved'].includes(change.status)) {
      throw new RepoError(2, `${changeId} is ${change.status}; cannot touch.`)
    }
    if (change.kind === 'tr' && change.touched.length >= 1) {
      throw new RepoError(2, TR_ONE_SECTION)
    }
    if (change.touched.some((item) => item.id === sectionId)) {
      throw new RepoError(2, `Section ${sectionId} is already on ${changeId}.`)
    }

    const locks = this.openLocks(change.manual)
    const holder = locks.get(sectionId)
    if (holder) throw new RepoError(2, `Section ${sectionId} is already on ${holder}.`)

    const section = this.findSection(change.manual, sectionId)
    if (section.managed) throw new RepoError(2, managedOpenError(section.title))
    const workingDir = `control/working/${change.id}`
    mkdirSync(this.abs(workingDir), { recursive: true })
    const working = `${workingDir}/${section.filename}`
    copyFileSync(this.abs(section.path), this.abs(working))

    change.touched.push({
      id: section.id,
      title: section.title,
      source: section.path,
      working,
      action,
    })
    change.history.push({
      at: nowIso(),
      action: 'touched',
      note: `${action} ${section.id} (${section.title})`,
    })
    this.writeChange(change)
    return this.readChange(changeId)
  }

  saveWorkingSection(
    changeId: string,
    sectionId: string,
    markdown: string,
    opts: { mark?: string; note?: string } = {},
  ): SectionFile {
    const change = this.readChange(changeId)
    if (change.status === 'launched' || change.status === 'withdrawn') {
      throw new RepoError(2, `A ${change.status} change cannot be edited.`)
    }
    if (change.status === 'ready-to-launch' || change.status === 'approval-requested') {
      throw new RepoError(2, `${changeId} is ${change.status}; return-to-edit before editing.`)
    }
    const touched = change.touched.find((item) => item.id === sectionId)
    if (!touched) throw new RepoError(3, `Section ${sectionId} is not on ${changeId}.`)
    const incoming = splitFrontmatter(markdown)
    if (incoming.meta.id !== sectionId) {
      throw new RepoError(2, 'Section id in frontmatter must not change.')
    }
    const existing = this.readSection(touched.working)
    if (inferManagedKind(existing.meta.title, existing.meta.managed)) {
      throw new RepoError(2, managedOpenError(existing.meta.title))
    }
    const next = withFrontmatter(
      { ...incoming.meta, id: existing.meta.id, rev_last_changed: existing.meta.rev_last_changed },
      incoming.body,
    )
    if (ensureTrailingNewline(next) === ensureTrailingNewline(existing.markdown)) {
      return existing
    }
    if (!(opts.mark ?? '').trim()) {
      throw new RepoError(2, 'Write mark is required (RF, GS, PC, …).')
    }
    let mark: { mark: string; note: string | undefined }
    try {
      mark = parseWriteMark(opts.mark ?? '', opts.note, touched.mark)
    } catch (error) {
      throw new RepoError(2, error instanceof Error ? error.message : 'Write mark is required.')
    }
    const written = this.writeSection(touched.working, next)
    touched.mark = mark.mark
    touched.mark_note = mark.note
    change.history.push({
      at: nowIso(),
      action: 'wrote',
      note: `wrote ${sectionId} ${formatWriteMark(mark.mark, mark.note)}`,
    })
    this.writeChange(change)
    return written
  }

  getSectionForChange(sectionId: string, changeId: string): SectionFile {
    const change = this.readChange(changeId)
    const touched = change.touched.find((item) => item.id === sectionId)
    if (!touched) throw new RepoError(3, `Section ${sectionId} is not on ${changeId}.`)
    return this.readSection(touched.working)
  }

  putSectionForChange(
    sectionId: string,
    changeId: string,
    markdown: string,
    opts: { mark?: string; note?: string } = {},
  ): SectionFile {
    return this.saveWorkingSection(changeId, sectionId, markdown, opts)
  }

  transition(changeId: string, action: ChangeAction, opts: { role?: string } = {}): ChangeRecord {
    const change = this.readChange(changeId)
    if (action === 'submit') {
      if (change.status !== 'draft' && change.status !== 'edit') {
        throw new RepoError(2, `${changeId} is ${change.status}; submit requires draft or edit.`)
      }
      if (!change.touched.length) {
        throw new RepoError(2, `${changeId} has no touched sections; touch a section first.`)
      }
      change.status = 'review'
      change.history.push({
        at: nowIso(),
        action: 'review',
        note: `submitted for review by ${opts.role ? formatRole(opts.role) : AUTHOR}`,
      })
      this.writeChange(change)
      this.trySnapshotReview(change)
      return this.readChange(changeId)
    }

    if (action === 'approve') {
      if (change.status !== 'review') {
        throw new RepoError(2, `${changeId} is ${change.status}; approve requires review.`)
      }
      if (!change.touched.length) throw new RepoError(2, `${changeId} has no touched sections.`)
      const open = this.listComments(changeId).filter((row) => row.status === 'open')
      if (open.length) {
        throw new RepoError(
          2,
          `${changeId} has ${open.length} open ${open.length === 1 ? 'query' : 'queries'}; answer Done, Stand, or Later before approve.`,
        )
      }
      change.status = change.instrument ? 'ready-to-launch' : 'approved'
      const actor = opts.role ? formatRole(opts.role) : AUTHOR
      change.history.push({
        at: nowIso(),
        action: change.status,
        note: `approved by ${actor}`,
      })
      this.writeChange(change)
      return this.readChange(changeId)
    }

    if (action === 'open-letter') {
      if (change.status === 'approval-requested') return this.readChange(changeId)
      if (change.status !== 'approved') {
        throw new RepoError(
          2,
          `${changeId} is ${change.status}; open-letter requires approved.`,
        )
      }
      if (change.kind === 'tr') {
        throw new RepoError(
          2,
          `${changeId} is a temporary revision; compose a memo, do not request approval.`,
        )
      }
      const manual = this.readManual(change.manual)
      if (manual.control_class === 'internal') {
        throw new RepoError(
          2,
          `${changeId} is internal; compose a memo rather than request approval.`,
        )
      }
      change.status = 'approval-requested'
      change.history.push({
        at: nowIso(),
        action: 'approval-requested',
        note: 'Opened the request letter',
      })
      this.writeChange(change)
      return this.readChange(changeId)
    }

    throw new RepoError(2, `Unknown action ${action}.`)
  }

  attachInstrument(
    changeId: string,
    input: {
      file?: string
      bytes?: Buffer
      filename?: string
      type: string
      authority: string
      dated: string
      reference?: string
    },
  ): ChangeRecord {
    const change = this.readChange(changeId)
    if (change.status === 'launched') {
      throw new RepoError(2, `${changeId} is already launched; cannot attach an instrument.`)
    }
    if (change.status === 'withdrawn') {
      throw new RepoError(2, `${changeId} is withdrawn; cannot attach an instrument.`)
    }
    if (!['approved', 'approval-requested', 'ready-to-launch', 'review', 'draft', 'edit'].includes(change.status)) {
      throw new RepoError(2, `${changeId} is ${change.status}; cannot attach an instrument.`)
    }

    const dated = input.dated.trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dated)) {
      throw new RepoError(2, `Instrument date must be YYYY-MM-DD (got ${dated}).`)
    }

    const type = input.type.trim() as InstrumentType
    const allowedTypes: InstrumentType[] = [
      'approval-letter',
      'acceptance-letter',
      'third-party-letter',
      'internal-letter',
    ]
    if (!allowedTypes.includes(type)) {
      throw new RepoError(2, `Unknown instrument type ${type}.`)
    }

    const letter = instrumentSource(input)
    const sha256 = sha256Hex(letter.bytes)
    const ext = path.extname(letter.filename) || '.bin'
    const authority = input.authority.trim()
    const destName = `${change.id}-${authority.replace(/\s+/g, '-').toLowerCase()}${ext}`
    const destRel = `control/instruments/${destName}`
    mkdirSync(this.abs('control', 'instruments'), { recursive: true })
    writeFileSync(this.abs(destRel), letter.bytes)

    const instrument: InstrumentRecord = {
      type,
      authority,
      file: destRel,
      sha256,
      dated,
      reference: input.reference?.trim() || undefined,
    }
    change.instrument = instrument
    if (POST_REVIEW.has(change.status)) {
      change.status = 'ready-to-launch'
    }
    change.history.push({
      at: nowIso(),
      action: 'instrument',
      note: `Attached ${type} (${authority}) ${destRel}`,
    })
    this.writeChange(change)
    return this.readChange(changeId)
  }

  showInstrument(changeId: string): InstrumentRecord {
    const change = this.readChange(changeId)
    if (!change.instrument) {
      throw new RepoError(3, `${changeId} has no attached instrument.`)
    }
    return change.instrument
  }

  /**
   * Store a composed letter. Internal full-rev memos *are* the instrument.
   * Regulator/third-party requests are not — issue still waits for an inbound attach.
   * TR compose is always a memo and is consumed by `issueTr` if no file is given.
   */
  composeLetter(
    changeId: string,
    input: {
      to: string
      from: string
      dated: string
      subject: string
      authority: string
      body: string
      as?: 'tr' | 'rev'
    },
  ): ChangeRecord {
    const change = this.readChange(changeId)
    if (change.status === 'launched') {
      throw new RepoError(2, `${changeId} is already launched; cannot compose a letter.`)
    }
    if (change.status === 'withdrawn') {
      throw new RepoError(2, `${changeId} is withdrawn; cannot compose a letter.`)
    }
    if (!['approved', 'approval-requested', 'ready-to-launch', 'review', 'draft', 'edit'].includes(change.status)) {
      throw new RepoError(2, `${changeId} is ${change.status}; cannot compose a letter.`)
    }

    const to = input.to.trim()
    const from = input.from.trim()
    const subject = input.subject.trim()
    const authority = input.authority.trim()
    const dated = input.dated.trim()
    const body = input.body.replace(/\s+$/, '')
    if (!to) throw new RepoError(2, 'Compose requires --to.')
    if (!from) throw new RepoError(2, 'Compose requires --from.')
    if (!subject) throw new RepoError(2, 'Compose requires --subject.')
    if (!authority) throw new RepoError(2, 'Compose requires --authority.')
    if (!body) throw new RepoError(2, 'Compose requires a Markdown body.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dated)) {
      throw new RepoError(2, `Letter date must be YYYY-MM-DD (got ${dated}).`)
    }

    const as = input.as === 'tr' ? 'tr' : 'rev'
    if (as === 'tr' && !TR_AUTHORITIES.has(authority.toLowerCase())) {
      throw new RepoError(
        2,
        `TR authority must be one of chief-pilot | ae | ceo | do (got ${input.authority}).`,
      )
    }

    const manual = this.readManual(change.manual)
    const kind: CorrespondenceKind =
      as === 'tr' || manual.control_class === 'internal' ? 'memo' : 'request'

    const source = renderComposedLetter({
      to,
      from,
      dated,
      subject,
      authority,
      change: change.id,
      kind,
    }, body)
    const bytes = Buffer.from(source, 'utf8')
    if (bytes.length > INSTRUMENT_MAX_BYTES) {
      throw new RepoError(2, 'Composed letter is too large (max 8 MiB).')
    }
    const sha256 = sha256Hex(bytes)
    const destRel =
      kind === 'memo' && as === 'rev'
        ? `control/instruments/${change.id}-memo.md`
        : `control/correspondence/${change.id}-${kind}.md`
    mkdirSync(this.abs(path.dirname(destRel)), { recursive: true })
    writeFileSync(this.abs(destRel), bytes)

    const correspondence: CorrespondenceRecord = {
      kind,
      to,
      from,
      dated,
      subject,
      authority,
      change: change.id,
      file: destRel,
      sha256,
    }
    change.correspondence = correspondence
    if (kind === 'memo' && as === 'rev') {
      change.instrument = {
        type: 'internal-letter',
        authority,
        file: destRel,
        sha256,
        dated,
      }
      if (POST_REVIEW.has(change.status)) {
        change.status = 'ready-to-launch'
      }
    } else if (kind === 'request' && (change.status === 'approved' || change.status === 'approval-requested')) {
      change.status = 'approval-requested'
    }
    change.history.push({
      at: nowIso(),
      action: 'compose',
      note:
        kind === 'request'
          ? `Composed request (${authority}) ${destRel} — not the launch instrument`
          : `Composed memo (${authority}) ${destRel}`,
    })
    this.writeChange(change)
    return this.readChange(changeId)
  }

  returnToEdit(changeId: string): ChangeRecord {
    const change = this.readChange(changeId)
    if (change.status === 'launched') {
      throw new RepoError(2, `${changeId} is launched; return-to-edit is only for pre-launch kickback.`)
    }
    if (change.status === 'withdrawn') {
      throw new RepoError(2, `${changeId} is withdrawn; return-to-edit is only for pre-launch kickback.`)
    }
    if (!['review', 'approved', 'approval-requested', 'ready-to-launch'].includes(change.status)) {
      throw new RepoError(
        2,
        `${changeId} is ${change.status}; return-to-edit requires review, approved, approval-requested, or ready-to-launch.`,
      )
    }
    change.status = 'edit'
    change.history.push({
      at: nowIso(),
      action: 'edit',
      note: 'Returned to edit (pre-launch kickback); next full revision number unchanged',
    })
    this.writeChange(change)
    return this.readChange(changeId)
  }

  withdraw(changeId: string, why: string): ChangeRecord {
    const reason = why.trim()
    if (!reason) throw new RepoError(2, 'A withdraw reason is required (--why).')
    const change = this.readChange(changeId)
    if (change.status === 'launched') {
      throw new RepoError(2, `${changeId} is launched; withdraw is dead after full or TR launch.`)
    }
    if (change.status === 'withdrawn') {
      throw new RepoError(2, `${changeId} is already withdrawn.`)
    }
    change.status = 'withdrawn'
    change.history.push({ at: nowIso(), action: 'withdrawn', note: reason })
    this.writeChange(change)
    return this.readChange(changeId)
  }

  /**
   * Full launch. Requires attached instrument. Assigns next_revision.
   */
  async issueFull(changeId: string, effective: string): Promise<IssueRecord> {
    const change = this.readChange(changeId)
    if (change.status === 'launched') {
      throw new RepoError(2, `${changeId} is already launched.`)
    }
    if (!change.instrument) {
      throw new RepoError(
        2,
        `${changeId} has no attached instrument. Attach a letter with \`instrument attach\`, or issue a temporary revision with \`tr issue\`.`,
      )
    }
    this.assertInstrumentNotRequest(change)
    if (!POST_REVIEW.has(change.status)) {
      throw new RepoError(
        2,
        `${changeId} is ${change.status}; full issue requires approved reviews and an instrument (ready-to-launch).`,
      )
    }
    if (change.instrument && change.status !== 'ready-to-launch') {
      change.status = 'ready-to-launch'
    }
    if (change.kind === 'tr') {
      throw new RepoError(
        2,
        `${changeId} is a temporary revision package; issue it with \`tr issue\`.`,
      )
    }
    if (!change.touched.length) throw new RepoError(2, `${changeId} has no touched sections.`)
    change.kind = 'rev'

    const effectiveDate = effective.trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
      throw new RepoError(2, `Effective date must be YYYY-MM-DD (got ${effectiveDate}).`)
    }

    const manual = this.readManual(change.manual)
    if (!CONTROL_CLASSES.has(manual.control_class)) {
      throw new RepoError(2, `Manual ${manual.id} has invalid control_class.`)
    }

    const revNum = manual.next_revision
    const issueId = `${manual.abbrev}-R${revNum}`
    const revLabel = `R${revNum}`
    const supersedes = change.supersedes ?? manual.current_issued
    const cfg = loadGitConfig(this.root)
    const gitTag = fullTagName(cfg, { abbrev: manual.abbrev, revision: String(revNum) })
    try {
      preflightLaunch(this.root, gitTag)
    } catch (error) {
      throwGit(error)
    }

    this.applyTouchedSections(change, revLabel)
    const allSections = this.listSections(manual.id)
    const issuedSections: IssueSection[] = allSections.map((section) => ({
      id: section.id,
      title: section.title,
      rev_last_changed: section.rev_last_changed,
    }))

    const parentId = manual.current_issued
    const toIncorporate = parentId
      ? this.listTrs({ manual: manual.id }).filter(
          (tr) => tr.state === 'launched' && tr.parent === parentId,
        )
      : []

    for (const tr of toIncorporate) {
      tr.state = 'incorporated'
      tr.incorporated_by = issueId
      this.writeTr(tr)
    }

    const updatedManual: ManualRecord = {
      ...manual,
      current_issued: issueId,
      next_revision: revNum + 1,
      effective: effectiveDate,
    }
    this.writeManual(updatedManual)

    const surface = updatedManual.pagination?.control_surface ?? 'rev-only'
    const hasLedgerFile = existsSync(this.abs('manuals', manual.id, 'ledger.yaml'))
    if (hasLedgerFile || surface === 'lep' || surface === 'les') {
      const touchedIds = new Set(change.touched.filter((item) => item.action !== 'delete').map((item) => item.id))
      const deletedIds = new Set(change.touched.filter((item) => item.action === 'delete').map((item) => item.id))
      const bumped = applyLaunchToLedger(this.readLedger(manual.id), {
        revNum,
        touchedIds,
        deletedIds,
        manual: updatedManual,
        sections: allSections,
      })
      this.writeLedger(manual.id, bumped)
    }

    const artifactRel = `artifacts/${issueId}.pdf`
    const issue: IssueRecord = {
      id: issueId,
      kind: 'full',
      state: 'launched',
      manual: manual.id,
      revision: revNum,
      control_class: manual.control_class,
      supersedes,
      change: change.id,
      effective: effectiveDate,
      instrument: change.instrument,
      manual_artifact: {
        file: artifactRel,
        sha256: PLACEHOLDER_ARTIFACT_SHA,
      },
      git_tag: gitTag,
      source_commit: null,
      git_skipped: false,
      incorporated_trs: toIncorporate.map((tr) => tr.id),
      launched_at: nowIso(),
      summary: change.title,
      sections: issuedSections,
    }
    // Persist issue before PDF render so managed ROR/LEP/TOC hydrate with the new revision.
    this.writeIssue(issue)

    mkdirSync(this.abs('artifacts'), { recursive: true })
    const pdf = await renderIssuedPdf(
      this.issuedBook(manual.id),
      { kind: 'regulator', figure: figureResolver(this.root, manual.id) },
      {
        persistLedger: (ledger) => this.writeLedger(manual.id, ledger),
        rehydrate: () => this.issuedBook(manual.id),
      },
    )
    writeFileSync(this.abs(artifactRel), pdf.bytes)
    issue.manual_artifact = {
      file: artifactRel,
      sha256: createHash('sha256').update(pdf.bytes).digest('hex'),
    }
    this.writeIssue(issue)

    change.status = 'launched'
    change.target_revision = issueId
    change.launch_kind = 'full'
    change.launch_id = issueId
    change.history.push({
      at: nowIso(),
      action: 'launched',
      note: `Full launch ${issueId} effective ${effectiveDate}`,
    })
    this.writeChange(change)

    try {
      snapshotLaunch(this.root, {
        tag: gitTag,
        message: `Launch ${issueId}`,
        persistSourceCommit: (sha, skipped) => {
          issue.source_commit = sha
          issue.git_skipped = skipped
          this.writeIssue(issue)
        },
      })
    } catch (error) {
      throwGit(error)
    }

    return this.readIssue(issueId)
  }

  issueTr(
    changeId: string,
    input: {
      parent: string
      authority: string
      file?: string
      bytes?: Buffer
      filename?: string
      expires?: string
    },
  ): TrRecord {
    const change = this.readChange(changeId)
    if (change.status === 'launched') {
      throw new RepoError(2, `${changeId} is already launched.`)
    }
    if (change.status === 'withdrawn') {
      throw new RepoError(2, `${changeId} is withdrawn.`)
    }
    if (!POST_REVIEW.has(change.status)) {
      throw new RepoError(
        2,
        `${changeId} is ${change.status}; tr issue requires approved (internal reviews done).`,
      )
    }
    if (change.kind === 'rev') {
      throw new RepoError(2, `${changeId} is a full revision package; issue it with \`issue\`.`)
    }
    if (!change.touched.length) throw new RepoError(2, `${changeId} has no touched sections.`)
    if (change.touched.length !== 1) {
      throw new RepoError(2, TR_ONE_SECTION)
    }
    change.kind = 'tr'

    const manual = this.readManual(change.manual)
    if (!manual.current_issued) {
      throw new RepoError(
        2,
        `${manual.abbrev} has never been full-launched. Full-launch R1 with an internal-letter first; temporary revisions require a launched parent.`,
      )
    }

    const parent = this.readIssue(input.parent)
    if (parent.state !== 'launched') {
      throw new RepoError(2, `Parent ${input.parent} is not launched.`)
    }
    if (parent.manual !== manual.id) {
      throw new RepoError(2, `Parent ${input.parent} is not a revision of ${manual.id}.`)
    }
    if (parent.id !== manual.current_issued) {
      throw new RepoError(
        2,
        `Parent ${input.parent} is not the current launched revision (${manual.current_issued}).`,
      )
    }

    const authority = input.authority.trim().toLowerCase()
    if (!TR_AUTHORITIES.has(authority)) {
      throw new RepoError(
        2,
        `TR authority must be one of chief-pilot | ae | ceo | do (got ${input.authority}).`,
      )
    }

    const letter = this.trLetterSource(change, input)

    let expires: string | null = null
    if (input.expires?.trim()) {
      expires = input.expires.trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) {
        throw new RepoError(2, `Expires must be YYYY-MM-DD (got ${expires}).`)
      }
    }

    const sha256 = sha256Hex(letter.bytes)
    const dated =
      !input.bytes && !input.file && change.correspondence?.kind === 'memo'
        ? change.correspondence.dated
        : todayDate()
    const seq = this.nextTrSeq(parent.id)
    const trId = `${parent.id}-TR${seq}`
    const cfg = loadGitConfig(this.root)
    const gitTag = trTagName(cfg, {
      abbrev: manual.abbrev,
      parent_revision: String(parent.revision),
      seq: String(seq),
    })
    try {
      preflightLaunch(this.root, gitTag)
    } catch (error) {
      throwGit(error)
    }

    const ext = path.extname(letter.filename) || '.bin'
    const destRel = `control/instruments/${trId}-${authority}${ext}`
    mkdirSync(this.abs('control', 'instruments'), { recursive: true })
    writeFileSync(this.abs(destRel), letter.bytes)

    const instrument: InstrumentRecord = {
      type: 'internal-letter',
      authority,
      file: destRel,
      sha256,
      dated,
    }

    // Operating content: apply working copies; keep section rev_last_changed at parent label
    const parentRevLabel = `R${parent.revision}`
    const sections = this.applyTouchedSections(change, parentRevLabel)

    const tr: TrRecord = {
      id: trId,
      kind: 'temporary-revision',
      state: 'launched',
      manual: manual.id,
      parent: parent.id,
      seq,
      change: change.id,
      authority,
      instrument,
      expires,
      incorporated_by: null,
      git_tag: gitTag ?? '',
      source_commit: null,
      git_skipped: false,
      launched_at: nowIso(),
      summary: change.title,
      sections,
    }
    this.writeTr(tr)

    change.status = 'launched'
    change.launch_kind = 'temporary'
    change.launch_id = trId
    change.instrument = instrument
    change.history.push({
      at: nowIso(),
      action: 'launched',
      note: `Temporary revision ${trId} against ${parent.id}`,
    })
    this.writeChange(change)

    try {
      snapshotLaunch(this.root, {
        tag: gitTag,
        message: `Launch ${trId}`,
        persistSourceCommit: (sha, skipped) => {
          tr.source_commit = sha
          tr.git_skipped = skipped
          this.writeTr(tr)
        },
      })
    } catch (error) {
      throwGit(error)
    }

    return this.readTr(trId)
  }

  listTrs(filter: { manual?: string } = {}): TrRecord[] {
    const dir = this.abs('control', 'trs')
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => name.endsWith('.yaml') && !name.startsWith('.'))
      .map((name) => this.readTr(name.replace(/\.yaml$/, '')))
      .filter((tr) => (filter.manual ? tr.manual === filter.manual : true))
      .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))
  }

  readTr(id: string): TrRecord {
    const file = this.abs('control', 'trs', `${id}.yaml`)
    if (!existsSync(file)) throw new RepoError(3, `TR ${id} not found.`)
    const raw = parseYaml(readLibraryText(file)) as TrRecord
    return {
      ...raw,
      expires: raw.expires ?? null,
      incorporated_by: raw.incorporated_by ?? null,
      git_tag: raw.git_tag ?? '',
      source_commit: raw.source_commit ?? null,
      git_skipped: raw.git_skipped,
      sections: raw.sections ?? [],
    }
  }

  writeTr(tr: TrRecord): void {
    mkdirSync(this.abs('control', 'trs'), { recursive: true })
    writeFileSync(this.abs('control', 'trs', `${tr.id}.yaml`), dumpYaml(tr))
  }

  launched(manualId: string): LaunchedStatus {
    const manual = this.readManual(manualId)
    const active_trs = manual.current_issued
      ? this.listTrs({ manual: manualId })
          .filter((tr) => tr.state === 'launched' && tr.parent === manual.current_issued)
          .map((tr) => tr.id)
      : []
    let tag: string | null = null
    let source_commit: string | null = null
    let tag_ok_flag = false
    if (manual.current_issued) {
      const issue = this.readIssue(manual.current_issued)
      tag = issue.git_tag || null
      source_commit = issue.source_commit ?? null
      tag_ok_flag = tagOk(this.root, tag, source_commit)
    }
    return {
      manual: manual.id,
      abbrev: manual.abbrev,
      full: manual.current_issued,
      full_state: manual.current_issued ? 'launched' : 'none',
      active_trs,
      next_full: manual.next_revision,
      next_full_launched: false,
      control_class: manual.control_class,
      tag,
      source_commit,
      tag_ok: tag_ok_flag,
    }
  }

  reviewSection(changeId: string, sectionId: string): SectionReview {
    const change = this.readChange(changeId)
    const section = change.touched.find((item) => item.id === sectionId)
    if (!section) throw new RepoError(3, `Section ${sectionId} is not on ${changeId}.`)
    const source = this.readSection(section.source)
    const working = this.readSection(section.working)
    const notes = readReviewNotes(this.root, changeId)
    const cfg = loadGitConfig(this.root)
    return {
      change,
      section,
      source: source.markdown,
      working: working.markdown,
      rows: lineDiff(source.markdown, working.markdown),
      comments: (notes?.comments ?? []).filter((row) => row.section === sectionId).map(normalizeQuery),
      commit: notes?.commit ?? changeBranchTip(this.root, changeId),
      branch: changeBranchName(cfg, changeId),
      notes_ref: REVIEW_NOTES_REF,
      can_comment: REVIEWER_STATUSES.has(change.status),
      can_answer: change.status === 'draft' || change.status === 'edit',
      theme: this.readTheme(change.manual),
    }
  }

  listComments(changeId: string): ReviewComment[] {
    this.readChange(changeId)
    return (readReviewNotes(this.root, changeId)?.comments ?? []).map(normalizeQuery)
  }

  addComment(
    changeId: string,
    input: { section: string; line: number; side: 'old' | 'new'; body: string },
  ): ReviewComment {
    const change = this.readChange(changeId)
    if (!REVIEWER_STATUSES.has(change.status)) {
      throw new RepoError(
        2,
        `${changeId} is ${change.status}; comments are written on the reviewer desk.`,
      )
    }
    const section = change.touched.find((item) => item.id === input.section)
    if (!section) throw new RepoError(3, `Section ${input.section} is not on ${changeId}.`)
    const body = input.body.trim()
    if (!body) throw new RepoError(2, 'Comment body is required.')
    const side = input.side
    if (side !== 'old' && side !== 'new') throw new RepoError(2, 'side must be old or new.')
    const line = Number(input.line)
    if (!Number.isInteger(line) || line < 1) throw new RepoError(2, 'line must be a 1-based integer.')

    const source = this.readSection(section.source)
    const working = this.readSection(section.working)
    const rows = lineDiff(source.markdown, working.markdown)
    const hit = rows.find((row) =>
      side === 'old' ? row.old_line === line : row.new_line === line,
    )
    if (!hit) throw new RepoError(2, `Line ${line} (${side}) is not in ${section.id}.`)

    const snap = this.snapshotChangeReview(change)
    const gitPath = toGitPath(this.root, this.abs(section.source))
    const existing = readReviewNotes(this.root, changeId)?.comments ?? []
    const comment: ReviewComment = {
      id: `rc-${randomBytes(4).toString('hex')}`,
      change: changeId,
      section: section.id,
      path: gitPath,
      line,
      side,
      body,
      author: AUTHOR,
      at: nowIso(),
      from: 'reviewer',
      cite: null,
      suggest: null,
      status: 'open',
      reason: null,
      basis: sha256Hex(Buffer.from(working.markdown)),
    }
    writeReviewNotes(this.root, changeId, snap.commit, [...existing.map(normalizeQuery), comment])
    return comment
  }

  answerComment(
    changeId: string,
    input: { comment: string; status: string; reason?: string },
  ): ReviewComment {
    const change = this.readChange(changeId)
    if (change.status !== 'draft' && change.status !== 'edit') {
      throw new RepoError(
        2,
        `${changeId} is ${change.status}; answer queries on the author desk (draft or edit).`,
      )
    }
    const status = input.status.trim() as QueryStatus
    if (status !== 'done' && status !== 'stand' && status !== 'later') {
      throw new RepoError(2, 'status must be done, stand, or later.')
    }
    const reason = (input.reason ?? '').trim()
    if ((status === 'stand' || status === 'later') && !reason) {
      throw new RepoError(2, `${status === 'stand' ? 'Stand' : 'Later'} requires a reason.`)
    }

    const notes = readReviewNotes(this.root, changeId)
    const comments = (notes?.comments ?? []).map(normalizeQuery)
    const index = comments.findIndex((row) => row.id === input.comment)
    if (index < 0) throw new RepoError(3, `Query ${input.comment} is not on ${changeId}.`)
    const current = comments[index]
    if (current.status !== 'open') {
      throw new RepoError(2, `${current.id} is already ${current.status}.`)
    }

    if (status === 'done') {
      const section = change.touched.find((item) => item.id === current.section)
      if (!section) throw new RepoError(3, `Section ${current.section} is not on ${changeId}.`)
      const nowHash = sha256Hex(Buffer.from(this.readSection(section.working).markdown))
      if (!current.basis || nowHash === current.basis) {
        throw new RepoError(
          2,
          `Done requires a change to the text of ${current.section}; use Stand to keep it.`,
        )
      }
    }

    const answered: ReviewComment = {
      ...current,
      status,
      reason: status === 'done' ? null : reason,
    }
    comments[index] = answered
    const snap = this.snapshotChangeReview(change)
    writeReviewNotes(this.root, changeId, snap.commit, comments)
    change.history.push({
      at: nowIso(),
      action: 'query',
      note: `${status} ${answered.id}${reason ? ` — ${reason}` : ''}`,
    })
    this.writeChange(change)
    return answered
  }

  private snapshotChangeReview(change: ChangeRecord): { commit: string; branch: string } {
    try {
      const files = change.touched.map((item) => ({
        gitPath: toGitPath(this.root, this.abs(item.source)),
        content: this.readSection(item.working).markdown,
      }))
      const marked = change.touched.filter((item) => item.mark)
      const message = marked.length
        ? marked
            .map((item) => snapshotMarkLine(change.id, item.id, item.mark!, item.mark_note))
            .join('\n')
        : `Revdesk review snapshot ${change.id}`
      return snapshotReview(this.root, change.id, files, message)
    } catch (error) {
      throwGit(error)
    }
  }

  private trySnapshotReview(change: ChangeRecord): void {
    try {
      this.snapshotChangeReview(change)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`warning: review snapshot skipped for ${change.id}: ${message}`)
    }
  }

  preview(changeId: string): ChangePreview {
    const change = this.readChange(changeId)
    const manual = this.readManual(change.manual)
    const sections = change.touched.map((item) => {
      const source = this.readSection(item.source)
      const working = this.readSection(item.working)
      return {
        id: item.id,
        title: item.title,
        action: item.action,
        source: item.source,
        working: item.working,
        unchanged: source.markdown === working.markdown,
        source_rev: source.meta.rev_last_changed,
        working_rev: working.meta.rev_last_changed,
      }
    })
    return { change, manual, sections }
  }

  listIssues(): IssueRecord[] {
    const dir = this.abs('control', 'issues')
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => name.endsWith('.yaml') && !name.startsWith('.'))
      .map((name) => this.readIssue(name.replace(/\.yaml$/, '')))
      .sort((a, b) => b.revision - a.revision)
  }

  readIssue(id: string): IssueRecord {
    const file = this.abs('control', 'issues', `${id}.yaml`)
    if (!existsSync(file)) throw new RepoError(3, `Issue ${id} not found.`)
    const raw = parseYaml(readLibraryText(file)) as Record<string, unknown>

    // Legacy Slice 1 shape → normalize
    if (!raw.kind) {
      const revisionRaw = raw.revision
      const revision =
        typeof revisionRaw === 'number'
          ? revisionRaw
          : parseIssueRevision(String(revisionRaw).startsWith('R') ? `${raw.id}` : String(id))
      const manual = this.readManual(String(raw.manual))
      return {
        id: String(raw.id),
        kind: 'full',
        state: 'launched',
        manual: String(raw.manual),
        revision: Number.isFinite(revision) ? revision : parseIssueRevision(id),
        control_class: manual.control_class,
        supersedes: null,
        change: String(raw.change ?? ''),
        effective: String(raw.effective),
        instrument: {
          type: instrumentTypeFor(manual.control_class),
          authority: manual.authority,
          file: 'control/instruments/legacy-placeholder.txt',
          sha256: String(raw.sha256 ?? PLACEHOLDER_ARTIFACT_SHA),
          dated: String(raw.issued ?? raw.effective),
        },
        manual_artifact: {
          file: String(raw.sha256 ? `artifacts/${raw.id}.pdf` : `artifacts/${raw.id}.pdf`),
          sha256: String(raw.sha256 ?? PLACEHOLDER_ARTIFACT_SHA),
        },
        git_tag: String(raw.git_tag ?? issuedTagGuess(manual.abbrev, revision)),
        source_commit: raw.source_commit == null ? null : String(raw.source_commit),
        git_skipped: Boolean(raw.git_skipped),
        incorporated_trs: [],
        launched_at: String(raw.issued ?? raw.effective),
        summary: String(raw.summary ?? ''),
        sections: normalizeIssueSections(raw.sections, String(raw.revision ?? '')),
      }
    }

    const revision = Number(raw.revision)
    const abbrev = this.readManual(String(raw.manual)).abbrev
    const storedTag = raw.git_tag == null ? '' : String(raw.git_tag)
    const git_tag =
      storedTag && storedTag !== String(raw.id)
        ? storedTag
        : issuedTagGuess(abbrev, revision)
    return {
      id: String(raw.id),
      kind: 'full',
      state: 'launched',
      manual: String(raw.manual),
      revision,
      control_class: raw.control_class as ControlClass,
      supersedes: raw.supersedes == null ? null : String(raw.supersedes),
      change: String(raw.change),
      effective: String(raw.effective),
      instrument: raw.instrument as InstrumentRecord,
      manual_artifact: raw.manual_artifact as IssueRecord['manual_artifact'],
      git_tag,
      source_commit: raw.source_commit == null ? null : String(raw.source_commit),
      git_skipped: raw.git_skipped == null ? undefined : Boolean(raw.git_skipped),
      incorporated_trs: (raw.incorporated_trs as string[]) ?? [],
      launched_at: String(raw.launched_at),
      summary: String(raw.summary ?? ''),
      sections: (raw.sections as IssueSection[]) ?? [],
    }
  }

  writeIssue(issue: IssueRecord): void {
    mkdirSync(this.abs('control', 'issues'), { recursive: true })
    writeFileSync(this.abs('control', 'issues', `${issue.id}.yaml`), dumpYaml(issueOnDisk(issue)))
  }

  gitStatus(): GitStatusInfo {
    return gitStatus(this.root)
  }

  syncLibrary(): SyncResult {
    try {
      return syncLibrary(this.root)
    } catch (error) {
      throwGit(error)
    }
  }

  private lastIssuedGitRef(manual: ManualRecord): string | null {
    if (!manual.current_issued) return null
    const trs = this.listTrs({ manual: manual.id })
      .filter(
        (tr) => tr.state === 'launched' && tr.parent === manual.current_issued && tr.git_tag,
      )
      .sort((a, b) => b.seq - a.seq)
    if (trs[0]?.git_tag) return trs[0].git_tag
    const issue = this.readIssue(manual.current_issued)
    return issue.git_tag || null
  }

  private applyTouchedSections(change: ChangeRecord, revLabel: string): IssueSection[] {
    return change.touched.map((item) => {
      const working = this.readSection(item.working)
      const meta: Frontmatter = { ...working.meta, rev_last_changed: revLabel }
      const markdown = withFrontmatter(meta, working.body)
      this.writeSection(item.working, markdown)
      this.writeSection(item.source, markdown)
      return { id: meta.id, title: meta.title, rev_last_changed: revLabel }
    })
  }

  private openLocks(manualId: string): Map<string, string> {
    const locks = new Map<string, string>()
    for (const change of this.listChanges()) {
      if (change.manual !== manualId) continue
      if (change.status === 'launched' || change.status === 'withdrawn') continue
      for (const section of change.touched) locks.set(section.id, change.id)
    }
    return locks
  }

  private nextChangeId(): string {
    const year = String(new Date().getFullYear())
    const prefix = `CHG-${year}-`
    let max = 0
    for (const change of this.listChanges()) {
      if (!change.id.startsWith(prefix)) continue
      const n = Number(change.id.slice(prefix.length))
      if (Number.isFinite(n)) max = Math.max(max, n)
    }
    return `${prefix}${String(max + 1).padStart(3, '0')}`
  }

  private nextTrSeq(parentId: string): number {
    let max = 0
    for (const tr of this.listTrs()) {
      if (tr.parent !== parentId) continue
      max = Math.max(max, tr.seq)
    }
    return max + 1
  }

  private trLetterSource(
    change: ChangeRecord,
    input: { file?: string; bytes?: Buffer; filename?: string },
  ): { bytes: Buffer; filename: string } {
    if (input.bytes || (input.file ?? '').trim()) {
      return instrumentSource(input)
    }
    const stored = change.correspondence
    if (stored?.kind !== 'memo') {
      throw new RepoError(
        2,
        `${change.id} has no TR letter. Compose a memo or attach a file.`,
      )
    }
    const abs = this.abs(stored.file)
    if (!existsSync(abs)) {
      throw new RepoError(3, `Composed memo not found: ${stored.file}`)
    }
    const bytes = readFileSync(abs)
    if (!bytes.length) throw new RepoError(2, 'Composed memo is empty.')
    return { bytes, filename: stored.file }
  }

  private assertInstrumentNotRequest(change: ChangeRecord): void {
    const file = change.instrument?.file ?? ''
    const requestFile =
      change.correspondence?.kind === 'request' ? change.correspondence.file : null
    if (file.startsWith('control/correspondence/') || (requestFile && file === requestFile)) {
      throw new RepoError(
        2,
        `${change.id} stored a request letter; that is not the launch instrument. Attach the inbound reply.`,
      )
    }
  }

  private hydrateCorrespondence(raw: unknown): CorrespondenceRecord | null {
    if (!raw || typeof raw !== 'object') return null
    const rec = raw as CorrespondenceRecord
    if (!rec.kind || !rec.file) return rec
    const abs = this.abs(rec.file)
    if (!existsSync(abs)) return rec
    return { ...rec, body: splitComposedBody(readFileSync(abs, 'utf8')) }
  }

  private readFrontmatter(absPath: string): Frontmatter {
    return splitFrontmatter(readLibraryText(absPath)).meta
  }

  private hydrateSection(file: SectionFile, manual: ManualDetail, ledger?: BookLedger): SectionFile {
    const kind = inferManagedKind(file.meta.title, file.meta.managed)
    if (!kind) return file
    const bookLedger = ledger ?? this.readLedger(manual.id)
    return hydrateManagedSection(file, {
      manual,
      meta: file.meta,
      kind,
      leaves: manual.sections.map(leafFromSection),
      issues: this.listIssues(),
      trs: this.listTrs({ manual: manual.id }),
      lep_rows: bookLedger.control_surface === 'lep' ? lepRows(bookLedger) : undefined,
      les_rows:
        bookLedger.control_surface === 'les'
          ? bookLedger.leaves
              .filter((leaf) => inferManagedKind(leaf.title) == null)
              .map((leaf) => ({ title: leaf.title, rev: formatRevNumber(leaf.rev_content) }))
          : undefined,
    })
  }
}

export function splitFrontmatter(markdown: string): { meta: Frontmatter; body: string } {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!match) throw new RepoError(2, 'Section is missing YAML frontmatter.')
  const raw = parseYaml(match[1]) as Partial<Frontmatter> & { managed?: string; lep_start?: string }
  if (!raw.id || !raw.title || !raw.rev_last_changed) {
    throw new RepoError(2, 'Frontmatter must include id, title, and rev_last_changed.')
  }
  const title = String(raw.title)
  const managed = inferManagedKind(title, raw.managed)
  const lep_start = raw.lep_start ? String(raw.lep_start) : null
  return {
    meta: {
      id: String(raw.id),
      title,
      rev_last_changed: String(raw.rev_last_changed),
      managed,
      lep_start,
    },
    body: match[2].replace(/^\n/, ''),
  }
}

export function withFrontmatter(meta: Frontmatter, body: string): string {
  const yaml = stringifyYaml(
    {
      id: meta.id,
      title: meta.title,
      rev_last_changed: meta.rev_last_changed,
      ...(meta.managed ? { managed: meta.managed } : {}),
      ...(meta.lep_start ? { lep_start: meta.lep_start } : {}),
    },
    { lineWidth: 0 },
  ).trimEnd()
  return `---\n${yaml}\n---\n\n${body.replace(/^\n+/, '')}`.replace(/\s*$/, '\n')
}

function parsePagination(raw: unknown): ManualPagination | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const surface = rec.control_surface
  if (surface !== 'lep' && surface !== 'les' && surface !== 'rev-only') return null
  return {
    control_surface: surface,
    lep_inferred: Boolean(rec.lep_inferred),
    regions: Array.isArray(rec.regions)
      ? rec.regions.map((region) => {
          const item = (region ?? {}) as Record<string, unknown>
          return {
            name: String(item.name ?? ''),
            scheme: String(item.scheme ?? ''),
            slots: Array.isArray(item.slots) ? item.slots.map((slot) => String(slot)) : undefined,
          }
        })
      : [],
  }
}

export function dumpYaml(value: unknown): string {
  return stringifyYaml(value, { lineWidth: 88 }).replace(/\s*$/, '\n')
}

export function formatReasonMeta(meta: ChangeReasonMeta): string {
  const type = meta.type.trim().toLowerCase()
  const ref = (meta.ref ?? '').trim()
  if (!ref) return meta.type
  if (type === 'opspec') return `OpSpec ${ref}`
  if (type === 'regulation' || type === 'cfr') return `14 CFR ${ref}`
  if (type === 'isbao') return `IS-BAO ${ref}`
  if (type === 'regulator') return `Regulator ${ref || 'kickback'}`.trim()
  return `${meta.type} ${ref}`.trim()
}

function issueOnDisk(issue: IssueRecord): Record<string, unknown> {
  return {
    id: issue.id,
    kind: issue.kind,
    state: issue.state,
    manual: issue.manual,
    revision: issue.revision,
    control_class: issue.control_class,
    supersedes: issue.supersedes,
    change: issue.change,
    effective: issue.effective,
    instrument: issue.instrument,
    manual_artifact: issue.manual_artifact,
    git_tag: issue.git_tag,
    source_commit: issue.source_commit ?? null,
    git_skipped: issue.git_skipped ?? false,
    incorporated_trs: issue.incorporated_trs,
    launched_at: issue.launched_at,
    summary: issue.summary,
    sections: issue.sections,
  }
}

function throwGit(error: unknown): never {
  if (error instanceof GitAdapterError) throw new RepoError(error.status, error.message)
  throw error
}

function normalizeQuery(row: {
  id: string
  change: string
  section: string
  path: string
  line: number
  side: 'old' | 'new'
  body: string
  author: string
  at: string
  from?: string | null
  cite?: string | null
  suggest?: string | null
  status?: string | null
  reason?: string | null
  basis?: string | null
}): ReviewComment {
  const from = row.from === 'gap' || row.from === 'author' ? row.from : 'reviewer'
  const status: QueryStatus =
    row.status === 'done' || row.status === 'stand' || row.status === 'later' ? row.status : 'open'
  return {
    id: row.id,
    change: row.change,
    section: row.section,
    path: row.path,
    line: row.line,
    side: row.side,
    body: row.body,
    author: row.author,
    at: row.at,
    from,
    cite: row.cite ?? null,
    suggest: row.suggest ?? null,
    status,
    reason: row.reason ?? null,
    basis: row.basis ?? null,
  }
}

function issuedTagGuess(abbrev: string, revision: number): string {
  return `issued/${abbrev}/${revision}`
}

const INSTRUMENT_EXTS = new Set(['.eml', '.txt', '.pdf'])
const INSTRUMENT_MAX_BYTES = 8 * 1024 * 1024

function assertInstrumentFile(src: string): void {
  const ext = path.extname(src).toLowerCase()
  if (!INSTRUMENT_EXTS.has(ext)) {
    throw new RepoError(
      2,
      `Instrument file must be .eml, .txt, or .pdf (got ${ext || 'no extension'}).`,
    )
  }
}

function correspondenceOnDisk(row: CorrespondenceRecord | null | undefined): CorrespondenceRecord | null {
  if (!row) return null
  return {
    kind: row.kind,
    to: row.to,
    from: row.from,
    dated: row.dated,
    subject: row.subject,
    authority: row.authority,
    change: row.change,
    file: row.file,
    sha256: row.sha256,
  }
}

function splitComposedBody(markdown: string): string {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  const body = match ? match[2] : markdown
  return body.replace(/^\n+/, '').replace(/\s+$/, '')
}

function renderComposedLetter(
  envelope: {
    to: string
    from: string
    dated: string
    subject: string
    authority: string
    change: string
    kind: CorrespondenceKind
  },
  body: string,
): string {
  const yaml = stringifyYaml(
    {
      to: envelope.to,
      from: envelope.from,
      dated: envelope.dated,
      subject: envelope.subject,
      authority: envelope.authority,
      change: envelope.change,
      kind: envelope.kind,
    },
    { lineWidth: 0 },
  ).trimEnd()
  return `---\n${yaml}\n---\n\n${body.replace(/^\n+/, '')}`.replace(/\s*$/, '\n')
}

function instrumentSource(input: { file?: string; bytes?: Buffer; filename?: string }): {
  bytes: Buffer
  filename: string
} {
  if (input.bytes) {
    const filename = path.basename((input.filename ?? '').trim())
    if (!filename) throw new RepoError(2, 'Instrument filename is required.')
    assertInstrumentFile(filename)
    if (!input.bytes.length) throw new RepoError(2, 'Instrument file is empty.')
    if (input.bytes.length > INSTRUMENT_MAX_BYTES) {
      throw new RepoError(2, 'Instrument file is too large (max 8 MiB).')
    }
    return { bytes: Buffer.from(input.bytes), filename }
  }
  const file = (input.file ?? '').trim()
  if (!file) throw new RepoError(2, 'Instrument file required.')
  const src = path.resolve(file)
  if (!existsSync(src)) throw new RepoError(3, `Instrument file not found: ${src}`)
  assertInstrumentFile(src)
  return { bytes: readFileSync(src), filename: src }
}

function parsePackageKind(raw: unknown): PackageKind {
  if (raw == null || raw === '' || raw === 'wip') return 'wip'
  const value = String(raw).trim().toLowerCase()
  if (value === 'tr' || value === 'rev' || value === 'wip') return value
  throw new RepoError(2, 'kind must be tr, rev, or omitted (named at review).')
}

function inferPackageKind(raw: unknown, launchKind?: unknown): PackageKind {
  if (raw === 'tr' || raw === 'rev' || raw === 'wip') return raw
  if (launchKind === 'temporary') return 'tr'
  if (launchKind === 'full') return 'rev'
  return 'wip'
}

function assertKindTouches(kind: PackageKind, count: number): void {
  if (count === 0) {
    throw new RepoError(2, 'A change must touch at least one section.')
  }
  if (kind === 'tr' && count !== 1) {
    throw new RepoError(2, TR_ONE_SECTION)
  }
}

function normalizeChangeStatus(raw: string): ChangeStatus {
  if (raw === 'in_review') return 'review'
  if (raw === 'issued') return 'launched'
  return raw as ChangeStatus
}

function normalizeControlClass(raw: Record<string, unknown>): ControlClass {
  if (typeof raw.control_class === 'string' && CONTROL_CLASSES.has(raw.control_class as ControlClass)) {
    return raw.control_class as ControlClass
  }
  const legacy = String(raw.control ?? '').toLowerCase()
  if (legacy.includes('approved')) return 'faa-approved'
  if (legacy.includes('accepted')) return 'faa-accepted'
  if (legacy.includes('third')) return 'third-party'
  if (legacy.includes('internal')) return 'internal'
  return 'faa-accepted'
}

function controlClassLabel(cc: ControlClass): string {
  switch (cc) {
    case 'faa-approved':
      return 'FAA-approved'
    case 'faa-accepted':
      return 'FAA-accepted'
    case 'third-party':
      return 'Third-party'
    case 'internal':
      return 'Internal'
  }
}

function defaultAuthority(cc: ControlClass): string {
  if (cc === 'faa-approved' || cc === 'faa-accepted') return 'poi'
  if (cc === 'third-party') return 'third-party'
  return 'chief-pilot'
}

function instrumentTypeFor(cc: ControlClass): InstrumentType {
  switch (cc) {
    case 'faa-approved':
      return 'approval-letter'
    case 'faa-accepted':
      return 'acceptance-letter'
    case 'third-party':
      return 'third-party-letter'
    case 'internal':
      return 'internal-letter'
  }
}

function normalizeCurrentIssued(
  value: unknown,
  abbrev: string,
): string | null {
  if (value == null || value === '' || value === 'null') return null
  const s = String(value)
  const full = s.match(/^([A-Za-z]+)-R(\d+)$/i)
  if (full) return `${full[1].toUpperCase()}-R${full[2]}`
  const m = s.match(/^R(\d+)$/i)
  if (m) return `${abbrev}-R${m[1]}`
  return s
}

function parseIssueRevision(idOrRev: string): number {
  const m = String(idOrRev).match(/R(\d+)$/i) || String(idOrRev).match(/^(\d+)$/)
  if (!m) return 0
  return Number(m[1])
}

function normalizeIssueSections(raw: unknown, fallbackRev: string): IssueSection[] {
  if (!Array.isArray(raw)) return []
  return raw.map((entry) => {
    if (typeof entry === 'string') {
      return { id: entry, title: entry, rev_last_changed: String(fallbackRev) }
    }
    const obj = entry as { id: string; title?: string; rev_last_changed?: string }
    return {
      id: obj.id,
      title: obj.title ?? obj.id,
      rev_last_changed: obj.rev_last_changed ?? String(fallbackRev),
    }
  })
}

function normalizeReason(raw: string | ChangeReasonMeta | undefined): {
  reason: string
  reason_meta?: ChangeReasonMeta
} {
  if (!raw) return { reason: '' }
  if (typeof raw === 'string') return { reason: raw.trim() }
  const meta = { type: String(raw.type ?? '').trim(), ref: raw.ref ? String(raw.ref).trim() : undefined }
  if (!meta.type) throw new RepoError(2, 'Reason must include type.')
  return { reason: formatReasonMeta(meta), reason_meta: meta }
}

function resolveReasonInput(input: {
  reason?: string
  reasonType?: string
  reasonRef?: string
}): string | ChangeReasonMeta | null {
  if (input.reasonType) {
    return { type: input.reasonType.trim(), ref: input.reasonRef?.trim() }
  }
  if (input.reason?.trim()) return input.reason.trim()
  return null
}

function formatRole(role: string): string {
  return role
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10)
}

function nowIso(): string {
  return new Date().toISOString()
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`
}

export { instrumentTypeFor }
export type { InstrumentAuthority }
