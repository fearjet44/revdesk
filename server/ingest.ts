import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { serializeBody } from '../src/schema/markdown.ts'
import { writeFigure } from './figures.ts'
import { GitAdapterError, snapshotLibrary } from './git.ts'
import { docxRawText, readDocx, roundTrips, walkDocx, type DocxLeaf } from './ingest/docx.ts'
import {
  bag,
  bagSize,
  coverageFor,
  GATE,
  gateProblem,
  minus,
  overlap,
  round,
  tokens,
  type Bag,
  type ImportReport,
} from './ingest/report.ts'
import { assignLepRows, ledgerOnDisk, seedLedger, type LepSourceRow } from './ledger.ts'
import { inferManagedKind } from './managed.ts'
import { RepoError } from './repo.ts'
import { readLibraryText, toolPath } from './tools.ts'
import type { ManualRecord, SectionSummary } from './types.ts'
import {
  guessPaperFonts,
  parsePdfFontNames,
  stringifyTheme,
  themeFromHouseStyle,
} from './theme.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const CATALOG_DIR = path.join(ROOT, 'fixtures', 'ingest', 'catalogs')

export type ControlSurface = 'lep' | 'les' | 'rev-only'
export type PageScheme =
  | 'roman-front'
  | 'letter-cover'
  | 'section-page'
  | 'chapter-page'
  | 'running'
  | 'none'
export type HouseStyle = 'nimbl-word' | 'unknown'
export type ControlClassGuess = 'faa-approved' | 'faa-accepted' | 'third-party' | 'internal'

export type PaginationRegion = {
  name: string
  scheme: PageScheme
  slots?: string[]
}

export type IngestSection = {
  kind: 'front' | 'section' | 'appendix'
  number: string | null
  title: string
  start: string | null
}

export type IngestClassification = {
  control_surface: ControlSurface
  control_class_guess: ControlClassGuess | null
  house_style: HouseStyle
  kind_guess: 'gom' | 'iom' | 'training-program' | 'unknown'
  pagination: {
    control_surface: ControlSurface
    lep_inferred: boolean
    regions: PaginationRegion[]
  }
  revision: { number: number | null; date: string | null; label: string | null }
  sections: IngestSection[]
  lep_slots: string[]
  signals: string[]
  theme_guess: {
    scheme: 'decimal' | 'nimbl'
    font: { body: string; heading: string }
    color: { paper: string; ink: string }
  }
  source: {
    filename: string
    pages: number | null
    creator: string | null
    producer: string | null
  }
}

export type CatalogHeading = {
  num: string
  title: string
  children?: CatalogHeading[]
}

export type CatalogLeaf = {
  /** Set when the leaf id is not derived from the title (imported books). */
  id?: string
  kind: 'front' | 'section' | 'appendix'
  number: string | null
  title: string
  start: string
  headings: CatalogHeading[]
}

export type IngestCatalog = {
  id: string
  title: string
  abbrev: string
  kind_guess: string
  control_class: ControlClassGuess
  owner: string
  authority: string
  instrument_required: boolean
  current_issued: string
  next_revision: number
  effective: string
  revision: { number: number; date: string; label: string }
  house_style: HouseStyle
  pagination: {
    control_surface: ControlSurface
    lep_inferred: boolean
    regions: PaginationRegion[]
  }
  lep_slots: string[]
  source: {
    supplier: string
    template: string
    corpus_file?: string
    note: string
  }
  leaves: CatalogLeaf[]
}

export type ScaffoldResult = {
  id: string
  root: string
  sections: number
  files: string[]
}

export type IngestApplyInput = {
  file?: string
  filename?: string
  bytes?: Buffer
  /** `source` brings in the book's text; `practice` writes placeholder text. Default `source`. */
  bodies?: 'source' | 'practice'
  /** Bring in a manual that already exists again. Default false. */
  replace?: boolean
  /** Write the book even when the completeness report is below the gate. Default false. */
  accept_gaps?: boolean
  /** Tests only: change the walked leaves before the report is built. */
  beforeReport?: (leaves: DocxLeaf[]) => void
}

export type IngestApplyResult = {
  id: string
  title: string
  abbrev: string
  catalog: string | null
  matched_gold: boolean
  bodies: 'source' | 'practice'
  root: string
  sections: number
  files: string[]
  classification: IngestClassification
  snapshot: { source_commit: string | null; skipped: boolean; pushed: boolean }
  /** Completeness report for a book brought in with its text; null for a practice copy. */
  report: ImportReport | null
}

const OPERATOR_PROSE =
  /Premier Air Charter|Palomar Airport|Carlsbad(?:, CA)?|Operations@Premier/gi

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
}

const LIBRARY_GIT_YAML = `enabled: true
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

// Instruments are hashed bytes: -text keeps a CRLF letter byte-exact on every OS.
const LIBRARY_GITATTRIBUTES = `* text=auto eol=lf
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

const VALID_ROMAN = new Set(Array.from({ length: 40 }, (_, i) => toRoman(i + 1)))

const LOREM = [
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.',
  'Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.',
  'Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.',
  'Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.',
  'Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium.',
  'Nemo enim ipsam voluptatem quia voluptas sit aspernatur aut odit aut fugit, sed quia consequuntur magni dolores.',
  'Neque porro quisquam est, qui dolorem ipsum quia dolor sit amet, consectetur, adipisci velit.',
  'At vero eos et accusamus et iusto odio dignissimos ducimus qui blanditiis praesentium voluptatum deleniti atque.',
]

const PLACEHOLDER_SHA = '0000000000000000000000000000000000000000000000000000000000000000'
const INSTRUMENT_SHA = '1111111111111111111111111111111111111111111111111111111111111111'

export function catalogPath(id: string): string {
  return path.join(CATALOG_DIR, `${id}.json`)
}

export function loadCatalog(id: string): IngestCatalog {
  const file = catalogPath(id)
  if (!existsSync(file)) throw new RepoError(3, `Ingest catalog ${id} not found.`)
  return JSON.parse(readFileSync(file, 'utf8')) as IngestCatalog
}

export function listCatalogs(): string[] {
  if (!existsSync(CATALOG_DIR)) return []
  return ['gom-lep', 'tp'].filter((id) => existsSync(catalogPath(id)))
}

export function classifyPdf(file: string): IngestClassification {
  const abs = path.resolve(file)
  if (!existsSync(abs)) throw new RepoError(3, `Source ${file} not found.`)
  const text = pdfToText(abs)
  const info = pdfInfo(abs)
  return classifyFromText(
    text,
    {
      filename: path.basename(abs),
      pages: info.pages,
      creator: info.creator,
      producer: info.producer,
    },
    pdfFonts(abs),
  )
}

export function classifyFromText(
  text: string,
  source: IngestClassification['source'],
  pdfNames: string[] = [],
): IngestClassification {
  const signals: string[] = []
  const hasLep = hasHeading(text, 'List of Effective Pages')
  const hasLes = hasHeading(text, 'List of Effective Sections')
  const hasRor =
    hasHeading(text, 'Record of Revision') ||
    hasHeading(text, 'Record of Permanent Revision') ||
    hasHeading(text, 'Record of Amendment')
  const hasToc = hasHeading(text, 'Table of Contents') || hasHeading(text, 'Contents')
  const hasNimblHead = /\b1\.1\.0\b/.test(text)
  const hasSectionOne = /section\s+1:/i.test(text)
  const hasRevFooter = /revision\s+\d+\s+\d{2}-[A-Za-z]{3}-\d{4}/i.test(text)
  const pdfMaker = /PDFMaker/i.test(source.creator ?? '') || /PDFMaker/i.test(source.producer ?? '')

  if (hasLep) signals.push('lep-heading')
  if (hasLes) signals.push('les-heading')
  if (hasRor) signals.push('record-of-revision')
  if (hasToc) signals.push('toc')
  if (hasNimblHead) signals.push('n-n-0-heads')
  if (hasSectionOne) signals.push('section-n-titles')
  if (hasRevFooter) signals.push('revision-date-footer')
  if (pdfMaker) signals.push('word-pdfmaker')
  if (pdfNames.length) signals.push('fonts-from-pdf')

  let control_surface: ControlSurface = 'rev-only'
  if (hasLep) control_surface = 'lep'
  else if (hasLes) control_surface = 'les'

  const house_style: HouseStyle =
    hasLep && hasRor && hasNimblHead && hasSectionOne && hasRevFooter ? 'nimbl-word' : 'unknown'
  if (house_style === 'nimbl-word') signals.push('house-style:nimbl-word')

  const kind_guess = guessKind(text)
  const control_class_guess = guessClass(kind_guess, text)
  const revision = extractRevision(text)
  const lep_slots = hasLep ? extractLepSlots(text) : []
  const sections = extractSections(text)
  const regions = buildRegions(lep_slots, control_surface)

  return {
    control_surface,
    control_class_guess,
    house_style,
    kind_guess,
    pagination: {
      control_surface,
      lep_inferred: control_surface === 'lep' && lep_slots.length === 0,
      regions,
    },
    revision,
    sections,
    lep_slots,
    signals,
    theme_guess: guessTheme(house_style, pdfNames),
    source,
  }
}

function guessTheme(
  house_style: HouseStyle,
  pdfNames: string[],
): IngestClassification['theme_guess'] {
  const base = themeFromHouseStyle(house_style)
  const fromPdf = pdfNames.length > 0
  return {
    scheme: base.heading.scheme,
    font: fromPdf ? guessPaperFonts(pdfNames) : { ...base.font },
    color: fromPdf || house_style === 'nimbl-word' ? { paper: '#ffffff', ink: '#1c1a14' } : { ...base.color },
  }
}

export type IngestUploadPreview = IngestClassification & {
  /** Completeness & LEP copy report for a `.docx` upload, computed in memory before writing. */
  report: ImportReport | null
}

export async function classifyUpload(filename: string, bytes: Buffer): Promise<IngestUploadPreview> {
  if (isDocx(filename)) {
    const model = await readDocx(bytes)
    const classification = classifyDocxText(model.raw, filename)
    const catalog = catalogFromClassification(classification)
    const { report } = await walkAndReportDocx(model, bytes, filename, classification, catalog, { acceptGaps: false })
    const revision = classification.revision.label
      ? classification.revision
      : { number: catalog.revision.number, date: catalog.revision.date, label: catalog.revision.label }
    return { ...classification, revision, report }
  }
  const source = materializeSource({ filename, bytes })
  try {
    return { ...(await classifySource(source.path, source.filename)), report: null }
  } finally {
    if (source.cleanup) rmSync(source.cleanup, { recursive: true, force: true })
  }
}

export async function classifySource(file: string, displayName?: string): Promise<IngestClassification> {
  const abs = path.resolve(file)
  if (!existsSync(abs)) throw new RepoError(3, `Source ${file} not found.`)
  const name = displayName ?? path.basename(abs)
  if (isDocx(name)) return classifyDocxText(await docxRawText(readFileSync(abs)), name)
  return classifySync(abs, name)
}

function isDocx(name: string): boolean {
  return name.toLowerCase().endsWith('.docx')
}

function classifyDocxText(raw: string, filename: string): IngestClassification {
  return classifyFromText(raw, { filename, pages: null, creator: 'docx', producer: null })
}

function classifySync(file: string, displayName?: string): IngestClassification {
  const abs = path.resolve(file)
  if (!existsSync(abs)) throw new RepoError(3, `Source ${file} not found.`)
  const name = displayName ?? path.basename(abs)
  if (name.toLowerCase().endsWith('.txt')) {
    return classifyFromText(readFileSync(abs, 'utf8'), {
      filename: name,
      pages: null,
      creator: null,
      producer: null,
    })
  }
  const report = classifyPdf(abs)
  return { ...report, source: { ...report.source, filename: name } }
}

export function matchGoldCatalog(report: IngestClassification): string | null {
  for (const id of listCatalogs()) {
    const catalog = loadCatalog(id)
    if (catalog.kind_guess !== report.kind_guess) continue
    if (catalog.pagination.control_surface !== report.control_surface) continue
    if (catalog.house_style !== report.house_style) continue
    const want = new Set(
      catalog.leaves.filter((leaf) => leaf.kind === 'section').map((leaf) => leaf.title.toLowerCase()),
    )
    const got = report.sections.filter((section) => section.kind === 'section')
    if (!got.length || want.size === 0) continue
    const overlap = got.filter((section) => want.has(section.title.toLowerCase())).length
    if (overlap >= Math.min(3, got.length) || overlap / got.length >= 0.5) return id
  }
  return null
}

export function catalogFromClassification(report: IngestClassification): IngestCatalog {
  const kind = report.kind_guess
  const title =
    kind === 'gom'
      ? 'General Operations Manual'
      : kind === 'iom'
        ? 'International Operations Manual'
        : kind === 'training-program'
          ? 'Training Program'
          : genericTitle(report.source.filename)
  const abbrev =
    kind === 'gom'
      ? 'GOM'
      : kind === 'iom'
        ? 'IOM'
        : kind === 'training-program'
          ? 'TP'
          : abbrevFrom(title)
  const id = slug(abbrev) || slug(title) || 'manual'
  const number = report.revision.number ?? 1
  const effective = isoFromRevDate(report.revision.date) ?? '2026-01-01'
  const control_class = report.control_class_guess ?? 'internal'
  const instrument_required = control_class !== 'internal'
  return {
    id,
    title,
    abbrev,
    kind_guess: kind,
    control_class,
    owner: 'Certificate holder',
    authority: instrument_required ? 'poi' : 'chief-pilot',
    instrument_required,
    current_issued: `${abbrev}-R${number}`,
    next_revision: number + 1,
    effective,
    revision: {
      number,
      date: effective,
      label: report.revision.label ?? `Revision ${number}`,
    },
    house_style: report.house_style,
    pagination: report.pagination,
    lep_slots: report.lep_slots,
    source: {
      supplier: 'ingest',
      template: report.house_style,
      note: `Structure from ${scrub(report.source.filename)}; bodies are lorem.`,
    },
    leaves: leavesFromReport(report),
  }
}

export async function applyIngest(input: IngestApplyInput, dataRoot: string): Promise<IngestApplyResult> {
  if (input.bodies === 'practice') return applyPractice(input, dataRoot)
  return applySource(input, dataRoot)
}

const SAMPLE_LIBRARY_REFUSAL =
  'This is the practice library that ships with Revdesk. Open your own library folder to bring in a real book, or choose a practice copy.'

function applyPractice(input: IngestApplyInput, dataRoot: string): IngestApplyResult {
  const bodies = 'practice'
  const replace = input.replace ?? false
  const source = materializeSource(input)
  try {
    if (isDocx(source.filename)) {
      throw new RepoError(
        2,
        'A practice copy takes a PDF or a text export. Bring a Word file in with its text, or export it to PDF for a practice copy.',
      )
    }
    const classification = classifySync(source.path, source.filename)
    // A real book is never swapped for the sanitized gold map.
    const gold = matchGoldCatalog(classification)
    const catalog = gold ? loadCatalog(gold) : catalogFromClassification(classification)
    guardExisting(dataRoot, catalog.id, replace)
    ensureLibraryGitConfig(dataRoot)
    if (replace) {
      rmSync(path.join(dataRoot, 'manuals', catalog.id, 'sections'), { recursive: true, force: true })
    }
    const written = writeCatalog(catalog, dataRoot)
    let snapshot
    try {
      snapshot = snapshotLibrary(dataRoot, `Ingest ${catalog.id} (structure, lorem bodies)`)
    } catch (error) {
      if (error instanceof GitAdapterError) throw new RepoError(error.status, error.message)
      throw error
    }
    return {
      id: catalog.id,
      title: catalog.title,
      abbrev: catalog.abbrev,
      catalog: gold,
      matched_gold: Boolean(gold),
      bodies,
      root: dataRoot,
      sections: written.sections,
      files: written.files,
      classification,
      snapshot: {
        source_commit: snapshot.source_commit,
        skipped: snapshot.git_skipped,
        pushed: snapshot.pushed,
      },
      report: null,
    }
  } finally {
    if (source.cleanup) rmSync(source.cleanup, { recursive: true, force: true })
  }
}

async function applySource(input: IngestApplyInput, dataRoot: string): Promise<IngestApplyResult> {
  const replace = input.replace ?? false
  if (insideSampleLibrary(dataRoot)) throw new RepoError(4, SAMPLE_LIBRARY_REFUSAL)
  const source = materializeSource(input)
  try {
    const docx = isDocx(source.filename)
    const bytes = readFileSync(source.path)
    const model = docx ? await readDocx(bytes) : null
    const classification = model ? classifyDocxText(model.raw, source.filename) : classifySync(source.path, source.filename)
    const catalog = catalogFromClassification(classification)
    guardExisting(dataRoot, catalog.id, replace)
    if (!model) {
      throw new RepoError(
        5,
        'Bring in a PDF by exporting it to Word first (Acrobat: Export PDF → Word). Native PDF import is not built yet.',
      )
    }

    const { walk, lep, bodies, report } = await walkAndReportDocx(
      model,
      bytes,
      source.filename,
      classification,
      catalog,
      { beforeReport: input.beforeReport, acceptGaps: input.accept_gaps === true },
    )
    const problem = gateProblem(report)
    if (problem && !report.accepted_gaps) throw new RepoError(2, problem)

    ensureLibraryGitConfig(dataRoot)
    if (replace) {
      rmSync(path.join(dataRoot, 'manuals', catalog.id, 'sections'), { recursive: true, force: true })
    }
    const figureFiles = new Set<string>()
    for (const leaf of walk.leaves) {
      for (const fig of leaf.figures) {
        const written = writeFigure(dataRoot, catalog.id, fig.bytes, fig.ext)
        if (!written.existed) figureFiles.add(`manuals/${catalog.id}/${written.src}`)
      }
    }
    const written = writeCatalog(catalog, dataRoot, {
      bodyFor: (_leaf, index) => bodies[index],
      source: { path: source.path, filename: source.filename },
      lep: lep.rows,
    })
    written.files.push(...figureFiles)
    const reportRel = `control/ingest/${catalog.id}.yaml`
    mkdirSync(path.join(dataRoot, 'control', 'ingest'), { recursive: true })
    writeFileSync(path.join(dataRoot, reportRel), stringifyYaml(report, { lineWidth: 120 }))
    written.files.push(reportRel)

    let snapshot
    try {
      snapshot = snapshotLibrary(dataRoot, `Ingest ${catalog.id} (source text)`)
    } catch (error) {
      if (error instanceof GitAdapterError) throw new RepoError(error.status, error.message)
      throw error
    }
    return {
      id: catalog.id,
      title: catalog.title,
      abbrev: catalog.abbrev,
      catalog: null,
      matched_gold: false,
      bodies: 'source',
      root: dataRoot,
      sections: written.sections,
      files: written.files,
      classification,
      snapshot: {
        source_commit: snapshot.source_commit,
        skipped: snapshot.git_skipped,
        pushed: snapshot.pushed,
      },
      report,
    }
  } finally {
    if (source.cleanup) rmSync(source.cleanup, { recursive: true, force: true })
  }
}

async function walkAndReportDocx(
  model: Awaited<ReturnType<typeof readDocx>>,
  bytes: Buffer,
  filename: string,
  classification: IngestClassification,
  catalog: IngestCatalog,
  options: { beforeReport?: (leaves: DocxLeaf[]) => void; acceptGaps: boolean },
): Promise<{
  walk: Awaited<ReturnType<typeof walkDocx>>
  lep: LepCopy
  bodies: string[]
  report: ImportReport
}> {
  const walk = await walkDocx(model.doc, { sections: classification.sections })
  applyWalkToCatalog(catalog, classification, walk, filename)
  const lep = copyLep(catalog, walk)
  options.beforeReport?.(walk.leaves)

  const prefix = idPrefix(catalog.id)
  const bodies = walk.leaves.map((leaf, index) => {
    const markdown = leaf.managed || !leaf.doc.content?.length ? '' : serializeBody(leaf.doc)
    if (markdown && !roundTrips(leaf.doc)) {
      throw new RepoError(
        5,
        `Leaf ${leafId(prefix, catalog.leaves[index])} would not read back the same in the editor. Nothing was written.`,
      )
    }
    return markdown
  })

  const report = buildImportReport(catalog, walk, lep, bodies, model, filename, bytes, options.acceptGaps)
  return { walk, lep, bodies, report }
}

function applyWalkToCatalog(
  catalog: IngestCatalog,
  classification: IngestClassification,
  walk: Awaited<ReturnType<typeof walkDocx>>,
  filename: string,
): void {
  if (classification.revision.number === null && walk.revision.number !== null) {
    const number = walk.revision.number
    catalog.current_issued = `${catalog.abbrev}-R${number}`
    catalog.next_revision = number + 1
    catalog.revision = { number, date: walk.revision.date ?? catalog.effective, label: `Revision ${number}` }
  }
  if (classification.revision.date === null && walk.revision.date) {
    catalog.effective = walk.revision.date
    catalog.revision.date = walk.revision.date
  }
  if (walk.regions.length) catalog.pagination = { ...catalog.pagination, regions: walk.regions }
  catalog.source = { supplier: 'ingest', template: catalog.house_style, note: `Structure and text from ${filename}.` }
  const prefix = idPrefix(catalog.id)
  const seen = new Set<string>()
  catalog.leaves = walk.leaves.map((leaf) => {
    const draft: CatalogLeaf = { kind: leaf.kind, number: leaf.number, title: leaf.title, start: leaf.start, headings: [] }
    const base = leafId(prefix, draft)
    let id = base
    for (let n = 2; seen.has(id); n += 1) id = `${base}-${n}`
    seen.add(id)
    return { ...draft, id }
  })
}

type LepCopy = {
  /** Rows the ledger copies; empty when the book's LEP is not copied. */
  rows: LepSourceRow[]
  copied: string[]
  held: Array<{ slot: string; reason: string }>
  guessed: Array<{ slot: string; how: string }>
  unpaginated: string[]
  start_unknown: string[]
}

/**
 * Lock step 4: the book's own LEP rows become the ledger. Each row keeps its slot as printed and its own
 * revision. A revision cell that does not read takes the current revision only when the row carries the
 * book's effective date; otherwise the row is held. Starts take the LEP's spelling (lock step 5).
 */
function copyLep(catalog: IngestCatalog, walk: Awaited<ReturnType<typeof walkDocx>>): LepCopy {
  const held = [...walk.lep_held]
  const none: LepCopy = { rows: [], copied: [], held, guessed: [], unpaginated: [], start_unknown: [] }
  if (catalog.pagination.control_surface !== 'lep' || !walk.lep_rows.length) return none
  const current = catalog.revision.number
  const rows: LepSourceRow[] = []
  const guessed: LepCopy['guessed'] = []
  for (const row of walk.lep_rows) {
    if (row.rev !== null) {
      rows.push({ slot: row.slot, rev: row.rev, group: row.group })
    } else if (!row.rev_text && !row.date) {
      rows.push({ slot: row.slot, rev: current, group: row.group })
      guessed.push({ slot: row.slot, how: `no revision on the row; current revision R${current}` })
    } else if (row.date && row.date === catalog.effective) {
      rows.push({ slot: row.slot, rev: current, group: row.group })
      guessed.push({
        slot: row.slot,
        how: `revision "${row.rev_text}" does not read; dated the book's effective date ${row.date}, so current revision R${current}`,
      })
    } else {
      held.push({
        slot: row.slot,
        reason: `revision "${row.rev_text}" does not read and the row is not dated the book's effective date`,
      })
    }
  }
  const spelling = new Map(rows.map((row) => [row.slot.toLowerCase(), row.slot]))
  for (const leaf of catalog.leaves) {
    if (leaf.start) leaf.start = spelling.get(leaf.start.toLowerCase()) ?? leaf.start
  }
  const assignment = assignLepRows(rows, summariesFromCatalog(catalog))
  if (!assignment.copied.length) return { ...none, held: [...held, ...assignment.held], guessed }
  catalog.lep_slots = assignment.copied
  catalog.pagination = { ...catalog.pagination, lep_inferred: false }
  return {
    rows,
    copied: assignment.copied,
    held: [...held, ...assignment.held],
    guessed,
    unpaginated: assignment.unpaginated,
    start_unknown: assignment.start_unknown,
  }
}

function buildImportReport(
  catalog: IngestCatalog,
  walk: Awaited<ReturnType<typeof walkDocx>>,
  lep: LepCopy,
  bodies: string[],
  model: { raw: string; ignored: string[] },
  filename: string,
  bytes: Buffer,
  acceptGaps: boolean,
): ImportReport {
  const prefix = idPrefix(catalog.id)
  const leaves: ImportReport['leaves'] = []
  const managed: ImportReport['managed'] = []
  const bulletins: ImportReport['bulletins'] = []
  let output: Bag = new Map()
  let excluded: Bag = new Map()
  const byLeaf: Record<string, number> = {}
  let flattened = 0
  const placeholders: ImportReport['figures']['placeholders'] = []
  const figureNames = new Set<string>()

  walk.leaves.forEach((leaf, index) => {
    const catalogLeaf = catalog.leaves[index]
    const id = leafId(prefix, catalogLeaf)
    const title = leafTitle(catalogLeaf)
    if (leaf.managed) {
      excluded = addBags(excluded, bag(leaf.source.flatMap(tokens)))
      managed.push({
        id,
        title,
        managed: leaf.managed,
        note: 'managed, regenerated',
        source_words: bagSize(bag(leaf.source.flatMap(tokens))),
        figures: leaf.managed_figures,
      })
      return
    }
    excluded = addBags(excluded, bag(leaf.converted.flatMap(tokens)))
    const cov = coverageFor({
      id,
      title,
      kind: leaf.kind,
      managed: null,
      bulletin: leaf.bulletin,
      source: leaf.source,
      converted: leaf.converted,
      markdown: bodies[index],
    })
    output = addBags(output, cov.output)
    leaves.push(leaf.bulletin ? { ...cov.report, note: 'bulletin, kept as front matter' } : cov.report)
    if (leaf.bulletin) bulletins.push({ id, title, note: 'bulletin, kept as front matter' })
    if (leaf.flattened) byLeaf[id] = leaf.flattened
    flattened += leaf.flattened
    for (const p of leaf.placeholders) placeholders.push({ leaf: id, ...p })
    for (const f of leaf.figures) figureNames.add(f.name)
  })

  for (const row of walk.dropped) {
    const words = tokens(row.text)
    for (let n = 0; n < row.count; n += 1) excluded = addBags(excluded, bag(words))
  }
  const source = minus(bag(tokens(model.raw)), excluded)
  const total = bagSize(source)
  const matched = overlap(source, output)
  const report: ImportReport = {
    manual: catalog.id,
    source: { filename, sha256: createHash('sha256').update(bytes).digest('hex') },
    gate: { ...GATE },
    passed: true,
    accepted_gaps: false,
    coverage: { overall: total ? round(matched / total) : 1, source_words: total, matched_words: matched },
    leaves,
    dropped_lines: walk.dropped,
    repeated_lines: walk.repeated_lines,
    managed,
    bulletins,
    flattened_cells: { count: flattened, by_leaf: byLeaf },
    figures: { written: figureNames.size, placeholders },
    converted: { typed_numbers: walk.stats.typed_numbers, callout_labels: walk.stats.callout_labels },
    substituted: {
      asterisks: walk.stats.asterisks,
      table_pipes: walk.stats.table_pipes,
      guarded_line_starts: walk.stats.guarded_line_starts,
      marks_dropped: walk.stats.marks_dropped,
    },
    lep: {
      rows: walk.lep_rows.length,
      unmatched_rows: walk.lep_unmatched,
      copied: lep.copied.length,
      held: lep.held,
      revision_guessed: lep.guessed,
    },
    pages: { unpaginated: lep.unpaginated, start_unknown: lep.start_unknown },
    ignored_elements: model.ignored,
  }
  report.passed = gateProblem(report) === null
  report.accepted_gaps = !report.passed && acceptGaps
  return report
}

function addBags(a: Bag, b: Bag): Bag {
  const out: Bag = new Map(a)
  for (const [token, n] of b) out.set(token, (out.get(token) ?? 0) + n)
  return out
}

function insideSampleLibrary(dataRoot: string): boolean {
  const sample = canonicalPath(path.join(ROOT, 'data'))
  const target = canonicalPath(dataRoot)
  const rel = path.relative(sample, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function canonicalPath(target: string): string {
  const abs = path.resolve(target)
  const missing: string[] = []
  let probe = abs
  while (!existsSync(probe)) {
    const parent = path.dirname(probe)
    if (parent === probe) return abs
    missing.unshift(path.basename(probe))
    probe = parent
  }
  return path.join(realpathSync(probe), ...missing)
}

function guardExisting(dataRoot: string, id: string, replace: boolean): void {
  if (!existsSync(path.join(dataRoot, 'manuals', id))) return
  if (!replace) {
    throw new RepoError(4, `A manual with id ${id} is already in this library. Choose replace to bring it in again.`)
  }
  if (manualHasHistory(dataRoot, id)) {
    throw new RepoError(
      4,
      `Manual ${id} has changes or launches since it was brought in. Replacing it would rewrite controlled history; start a revision instead.`,
    )
  }
}

function manualHasHistory(dataRoot: string, id: string): boolean {
  const records = (name: string): Record<string, unknown>[] => {
    const dir = path.join(dataRoot, 'control', name)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((file) => file.endsWith('.yaml') && !file.startsWith('.'))
      .map((file) => (parseYaml(readLibraryText(path.join(dir, file))) ?? {}) as Record<string, unknown>)
  }
  return (
    records('changes').some((row) => row.manual === id) ||
    records('trs').some((row) => row.manual === id) ||
    records('issues').some((row) => row.manual === id && row.change !== 'CHG-BASELINE')
  )
}

export function scaffoldCatalog(id: string, dataRoot: string): ScaffoldResult {
  return writeCatalog(loadCatalog(id), dataRoot)
}

type WriteOptions = {
  /** Leaf body; practice copies use `loremBody`. */
  bodyFor?: (leaf: CatalogLeaf, index: number) => string
  /** The book this came from, for an honest baseline. */
  source?: { path: string; filename: string }
  /** The book's own LEP rows, copied into the ledger. */
  lep?: LepSourceRow[]
}

function writeCatalog(catalog: IngestCatalog, dataRoot: string, options: WriteOptions = {}): ScaffoldResult {
  const bodyFor = options.bodyFor ?? loremBody
  const files: string[] = []
  const manualDir = path.join(dataRoot, 'manuals', catalog.id)
  const sectionDir = path.join(manualDir, 'sections')
  mkdirSync(sectionDir, { recursive: true })

  writeFileSync(path.join(manualDir, 'manual.yaml'), dumpManualYaml(catalog))
  files.push(`manuals/${catalog.id}/manual.yaml`)
  const themePath = path.join(manualDir, 'theme.yaml')
  if (!existsSync(themePath)) {
    writeFileSync(themePath, stringifyTheme(themeFromHouseStyle(catalog.house_style)))
    files.push(`manuals/${catalog.id}/theme.yaml`)
  }

  const prefix = idPrefix(catalog.id)
  const revLabel = `R${catalog.revision.number}`
  catalog.leaves.forEach((leaf, index) => {
    const filename = leafFilename(index, leaf)
    const title = leafTitle(leaf)
    const managed = inferManagedKind(title)
    const body = bodyFor(leaf, index)
    const markdown = [
      '---',
      `id: ${leafId(prefix, leaf)}`,
      `title: ${yamlPlain(title)}`,
      `rev_last_changed: ${revLabel}`,
      ...(managed ? [`managed: ${managed}`] : []),
      ...(leaf.start ? [`lep_start: ${leaf.start}`] : []),
      '---',
      '',
      body.replace(/\s*$/, '\n'),
    ].join('\n')
    writeFileSync(path.join(sectionDir, filename), markdown)
    files.push(`manuals/${catalog.id}/sections/${filename}`)
  })

  const ledger = seedLedger(manualFromCatalog(catalog), summariesFromCatalog(catalog), { lep: options.lep })
  writeFileSync(path.join(manualDir, 'ledger.yaml'), stringifyYaml(ledgerOnDisk(ledger), { lineWidth: 100 }))
  files.push(`manuals/${catalog.id}/ledger.yaml`)

  writeBaseline(dataRoot, catalog, files, options.source)
  return { id: catalog.id, root: dataRoot, sections: catalog.leaves.length, files }
}

export function formatClassification(report: IngestClassification): string {
  const lines = [
    `${report.source.filename}  ${report.control_surface}  ${report.house_style}`,
    `class ${report.control_class_guess ?? '—'}  kind ${report.kind_guess}`,
    `revision ${report.revision.label ?? '—'}  pages ${report.source.pages ?? '—'}`,
    `lep_slots ${report.lep_slots.length}  inferred ${report.pagination.lep_inferred}`,
    `regions ${report.pagination.regions.map((r) => r.scheme).join(', ') || '—'}`,
    `signals ${report.signals.join(', ') || '—'}`,
    `theme ${report.theme_guess.scheme}  ${report.theme_guess.font.body} / ${report.theme_guess.font.heading}  ${report.theme_guess.color.paper}`,
    '',
    'SECTIONS',
  ]
  for (const section of report.sections) {
    const num = (section.number ?? '—').padEnd(6)
    const start = (section.start ?? '—').padEnd(8)
    lines.push(`  ${section.kind.padEnd(8)}  ${num}  ${start}  ${section.title}`)
  }
  return lines.join('\n')
}

function guessKind(text: string): IngestClassification['kind_guess'] {
  // Classify from cover / opening front matter only; never scan TOC entries or body prose for other manual names.
  const rawHead = text.slice(0, 3500)
  const cutoff = rawHead.search(
    /(?:^|\n|\f)[ \t]*(?:(?:\*?[\dA-Z]+(?:\.[\dA-Z]+)*\.?[ \t]+)?(?:(?:master\s+)?table of contents|contents)\b|(?:section|chapter)\s*1\b)/i,
  )
  const cover = (cutoff > 0 ? rawHead.slice(0, cutoff) : rawHead).replace(/\s+/g, ' ')
  const hits: Array<{ kind: IngestClassification['kind_guess']; index: number }> = []
  const check = (kind: IngestClassification['kind_guess'], re: RegExp) => {
    const m = re.exec(cover)
    if (m) hits.push({ kind, index: m.index })
  }
  check('gom', /\b(?:general|company)\s+operations?\s+manual\b|\bGOM\b/i)
  check(
    'iom',
    /\binternational\s+operations?\s+(?:procedures?\s+)?manual\b|\boceanic\s+and\s+international\s+procedures?\b|\bIOPM\b|\bIOM\b/i,
  )
  check('training-program', /\b(?:flight\s+operations\s+)?training\s+(?:program|manual)\b|\bgeneral\s+training\s+manual\b/i)
  if (!hits.length) return 'unknown'
  hits.sort((a, b) => a.index - b.index)
  return hits[0].kind
}

function guessClass(
  kind: IngestClassification['kind_guess'],
  text: string,
): ControlClassGuess | null {
  const head = text.slice(0, 8000)
  if (/faa[\s-]*approved/i.test(head) && kind === 'training-program') return 'faa-approved'
  if (kind === 'training-program') return 'faa-approved'
  if (kind === 'gom' || kind === 'iom') return 'faa-accepted'
  if (/faa[\s-]*accepted/i.test(head)) return 'faa-accepted'
  if (/faa[\s-]*approved/i.test(head)) return 'faa-approved'
  return null
}

const MONTH_NAME =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const ANY_DATE_RE = new RegExp(
  String.raw`\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}-${MONTH_NAME}-\d{2,4}|\d{1,2}\s+${MONTH_NAME}\s+\d{4}|${MONTH_NAME}\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})\b`,
  'i',
)

function revLabelFor(word: string, n: number): string {
  const lower = word.toLowerCase()
  if (lower.startsWith('amend')) return `Amendment ${n}`
  if (lower.startsWith('reissue')) return `Reissue ${n}`
  return `Revision ${n}`
}

function extractRevision(text: string): IngestClassification['revision'] {
  // 1. Explicit declaration on the cover / opening front matter (stop before any ROR/LEP/LES/TOC table).
  const rawHead = text.slice(0, 3500)
  const frontTable = rawHead.search(
    /(?:^|\n|\f)[ \t]*(?:(?:\*?[\dA-Z]+(?:\.[\dA-Z]+)*\.?[ \t]+)?(?:record of (?:permanent )?revisions?|record of amendments?|list of effective (?:pages|sections)|(?:master\s+)?table of contents))\b/i,
  )
  const head = frontTable > 0 ? rawHead.slice(0, frontTable) : rawHead
  const coverRe =
    /(?:^|[\s(])(Revision|Rev\.?|Amendment|Reissue)[ \t]*(?:No\.?|#|:|-)?[ \t]*(\d{1,3})\b(?!\s*[-–]\s*(?:\d|Present))/gi
  let coverHit: { number: number; date: string | null; label: string } | null = null
  for (const match of head.matchAll(coverRe)) {
    const word = match[1]
    const n = Number(match[2])
    if (n > 200) continue
    const idx = match.index ?? 0
    const after = head.slice(idx + match[0].length, idx + match[0].length + 120)
    const before = head.slice(Math.max(0, idx - 120), idx)
    const date = after.match(ANY_DATE_RE)?.[0] ?? before.match(ANY_DATE_RE)?.[0] ?? null
    coverHit = { number: n, date, label: revLabelFor(word, n) }
    break
  }

  // 2. Scan LEP / LES / ROR / Nimbl footers and take the highest dated revision number (current issue).
  const lepSlice = findLepBlob(text)
  const lesRorSlice = lepSlice ? '' : findLesOrRorBlob(text)
  const scanText = lepSlice || lesRorSlice || text.slice(0, 20000)
  let bestN = -1
  let bestDate: string | null = null
  let bestWord = 'Revision'
  const record = (n: number, word: string, date: string | null) => {
    if (n < 0 || n > 200) return
    if (n > bestN || (n === bestN && !bestDate && date)) {
      bestN = n
      bestWord = word
      bestDate = date
    }
  }

  // Nimbl footer pattern anywhere in text (preserves exact fixture dates).
  const nimblRe = /Revision\s+(\d{1,3})\s+(\d{2}-[A-Za-z]{3}-\d{4})/g
  for (const match of text.matchAll(nimblRe)) {
    record(Number(match[1]), 'Revision', match[2])
  }

  // LEP / LES / ROR rows: `Rev 21  15-May-2024`, `R-36  06 OCT 2023`, `Amendment No. 20  25-Mar-2024`, `Rev-0  02/15/24`.
  // Require a date immediately after `R-<n>` (or on the same line for full words) so page slots like `R-130`
  // or stray prose mentions ("Revision 3 of AC ...") are never mistaken for the manual's current revision.
  const rowRevRe = new RegExp(
    String.raw`\b(Revision|Rev\.?|Amendment(?:\s+No\.?)?|Reissue|R-)[ \t]*[:#-]?[ \t]*(\d{1,3})\b(?:[ \t]+(${ANY_DATE_RE.source}))?`,
    'gi',
  )
  for (const match of scanText.matchAll(rowRevRe)) {
    const word = match[1]
    const n = Number(match[2])
    let date: string | null = match[3] ?? null
    if (!date) {
      // Bare `R-N` without an immediate following date could be a Section R page slot (`R-130  R-36  06 OCT 2023`).
      if (/^r-$/i.test(word)) continue
      const idx = match.index ?? 0
      const lineRest = scanText.slice(idx + match[0].length, idx + match[0].length + 50).split(/\r?\n/)[0] ?? ''
      date = lineRest.match(ANY_DATE_RE)?.[0] ?? null
    }
    if (!date) continue
    record(n, word, date)
  }

  // Explicit cover declaration wins (including Revision 0) when present.
  if (coverHit) {
    return {
      number: coverHit.number,
      date: coverHit.date ?? (bestN === coverHit.number ? bestDate : null),
      label: coverHit.label,
    }
  }
  if (bestN >= 0) {
    return { number: bestN, date: bestDate, label: revLabelFor(bestWord, bestN) }
  }
  return { number: null, date: null, label: null }
}

function findLesOrRorBlob(text: string): string {
  const re =
    /(?:^|\n|\f)[ \t]*(?:(?:\*?[\dA-Z]+(?:\.[\dA-Z]+)*\.?[ \t]+)?(?:list of effective sections|record of (?:permanent )?revisions?|record of amendments?))\b/gi
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0
    const lineEnd = text.indexOf('\n', idx + 1)
    const line = text.slice(idx, lineEnd === -1 ? text.length : lineEnd)
    if (/\.{3,}|(?:\.\s){3,}/.test(line)) continue
    let blob = text.slice(idx, idx + 20000)
    const stop = blob.slice(200).search(/\f[ \t]*(?:(?:master\s+)?table of contents|contents|(?:section|chapter)\s+1\b)/i)
    if (stop >= 0) blob = blob.slice(0, stop + 200)
    return blob
  }
  return ''
}

function findLepBlob(text: string): string {
  const re = /list of effective pages/gi
  let fallback = -1
  let chosen = -1
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0
    const lineStart = text.lastIndexOf('\n', idx) + 1
    const lineEnd = text.indexOf('\n', idx)
    const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd)
    // Skip TOC entries like `List of Effective Pages ......... iii` or `List of Effective Pages (LOEP)   LOEP-I`
    if (/\.{3,}|(?:\.\s){3,}/.test(line)) continue
    if (/(?:list of effective pages(?:\s*\([^)]*\))?)\s{2,}(?:[A-Z]+-)?(?:[ivxlc]+|\d+(?:-\d+)?)\s*$/i.test(line.trim())) {
      continue
    }
    if (fallback === -1) fallback = idx
    const ahead = text.slice(idx, idx + 800)
    if (/\b(?:page(?:\s+no\.?|\s*#)?|rev(?:ision|\.)?(?:\s+no\.?)?|amendment|status|effective\s+date)\b/i.test(ahead)) {
      chosen = idx
      break
    }
  }
  const start = chosen >= 0 ? chosen : fallback
  if (start === -1) return ''
  let blob = text.slice(start, start + 65000)
  // Stop at the first subsequent page break that starts the TOC or body rather than continuing the LEP.
  const stopRe = /\f[ \t]*(?:(?:\*?[\dA-Z]+(?:\.[\dA-Z]+)*\.?[ \t]+)?(?:(?:master\s+)?table of contents|contents|source of training)|(?:section|chapter)\s+1\b)/gi
  for (const match of blob.slice(400).matchAll(stopRe)) {
    const pos = (match.index ?? 0) + 400
    const preview = blob.slice(pos, pos + 400)
    // Do not stop if the page still looks like an LEP continuation (e.g. `LIST OF EFFECTIVE PAGES` header or `TOC-1  R-36`).
    if (/list of effective pages/i.test(preview) || /\bTOC-1[ \t]+(?:Rev|R-)/i.test(preview)) continue
    blob = blob.slice(0, pos)
    break
  }
  return blob
}

function extractLepSlots(text: string): string[] {
  const blob = findLepBlob(text)
  if (!blob) return []
  const slots: string[] = []
  const seen = new Set<string>()
  const add = (raw: string) => {
    const slot = normalizeSlot(raw)
    if (!slot || seen.has(slot)) return
    seen.add(slot)
    slots.push(slot)
  }

  // Pattern 1: `<slot>  (Revision|Rev|Rev-|R-|Amendment No.|Original) ...`
  const slotPat = String.raw`(?:[A-Z]{1,4}(?:-[A-Z])?-\d{1,3}|\d{1,2}-(?:[ivx]{1,5}|\d{1,3})|[ivxlc]{1,7})`
  const rowRe = new RegExp(
    String.raw`(?:^|[\s|])(${slotPat})[ \t]+(?:(?:Revision|Rev[.\-]?|Amendment(?:\s+No\.?)?|R-?)[ \t]*(?:\d{1,3}|Original|Orig\.?)|Original)\b`,
    'gim',
  )
  for (const match of blob.matchAll(rowRe)) add(match[1])

  // Pattern 1b: `<slot>  <date>  <rev/change>` (date column before revision, e.g. `0-1  11/02/22  50 - Revision`)
  const dateSlotRe = new RegExp(
    String.raw`(?:^|[\s|])(${slotPat})[ \t]+(?:${ANY_DATE_RE.source})[ \t]+(?:(?:\d{1,3}[ \t]*[-–][ \t]*)?(?:Revision|Rev[.\-]?|Amendment|Original|Orig\.?)|\d{1,3})\b`,
    'gim',
  )
  for (const match of blob.matchAll(dateSlotRe)) add(match[1])

  // Pattern 2: tabular `Chapter  Page  Revision  Date` (e.g. `0   1   47   2023-06-16`)
  if (slots.length < 5 && /\bchapter\b[^\n]*\bpage\b/i.test(blob.slice(0, 800))) {
    const chPgRe =
      /(?:^|\s{2,})(\d{1,2})[ \t]+(\d{1,3})[ \t]+(?:\d{1,3}|Original)[ \t]+(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{1,2}-[A-Za-z]{3}-\d{2,4})/gim
    for (const match of blob.matchAll(chPgRe)) add(`${match[1]}-${match[2]}`)
  }

  // Pattern 2b: range-style LEP rows (`1-1 to 1-6  43  1/30/2024` or `Chapter 1: page 1 - 10  Amendment: 39`)
  if (slots.length < 5) {
    const rangeSlotRe =
      /(\d{1,2})-(\d{1,3})[ \t]+(?:to|[-–])[ \t]+(\d{1,2})-(\d{1,3})[ \t]+(?:\d{1,3}|Rev[.-]?\s*\d{1,3}|Original)/gim
    for (const match of blob.matchAll(rangeSlotRe)) {
      const ch = match[1]
      if (ch !== match[3]) continue
      const from = Number(match[2])
      const to = Number(match[4])
      if (from >= 1 && to >= from && to - from <= 200) {
        for (let p = from; p <= to; p += 1) add(`${ch}-${p}`)
      }
    }
    const chRangeRe =
      /\bChapter[ \t]+(\d{1,2}):[ \t]*pages?[ \t]+(\d{1,3})(?:[ \t]*[-–][ \t]*(\d{1,3}))?[ \t]+(?:Amendment|Revision|Rev)/gim
    for (const match of blob.matchAll(chRangeRe)) {
      const ch = match[1]
      const from = Number(match[2])
      const to = match[3] ? Number(match[3]) : from
      if (from >= 1 && to >= from && to - from <= 200) {
        for (let p = from; p <= to; p += 1) add(`${ch}-${p}`)
      }
    }
  }

  // Pattern 3: bare numeric `Page  Rev  Date` inside LEP (`1   38   11/01/21`) when no prefixed slots matched.
  if (slots.length === 0) {
    const bareRe =
      /(?:^|\s{2,})(\d{1,3})[ \t]+\d{1,3}[ \t]+(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}-[A-Za-z]{3}-\d{2,4})/gm
    for (const match of blob.matchAll(bareRe)) {
      const n = Number(match[1])
      if (n >= 1 && n <= 999 && !seen.has(String(n))) {
        seen.add(String(n))
        slots.push(String(n))
      }
    }
  }

  return slots
}

function findTocBlob(text: string): string {
  const headingRe =
    /(?:^|\n|\f)[ \t]*(?:(?:\*?[\dA-Z]+(?:\.[\dA-Z]+)*\.?[ \t]+)?\*?(?:Master\s+)?Table\s+of\s+Contents|CONTENTS)\b/gi
  for (const match of text.matchAll(headingRe)) {
    const idx = match.index ?? 0
    const lineEnd = text.indexOf('\n', idx + 1)
    const line = text.slice(idx, lineEnd === -1 ? text.length : lineEnd).trim()
    // Skip TOC entry lines (`Table of Contents .......... iii`) and LEP section headers (`TABLE OF CONTENTS (TOC)`)
    if (/\.{3,}|(?:\.\s){3,}/.test(line)) continue
    const ahead = text.slice(idx, idx + 400)
    if (/\bTOC-1[ \t]+(?:Rev|R-)/i.test(ahead)) continue
    let blob = text.slice(idx, idx + 45000)
    const body = blob.search(/\f[^\f]{0,200}(?:Section|Chapter)\s+1[:.\s]\s*(?!.*(?:\.{3}|\.\s\.))/)
    if (body > 200) blob = blob.slice(0, body)
    return blob
  }
  return ''
}

function extractSections(text: string): IngestSection[] {
  const blob = findTocBlob(text)
  if (!blob) return extractSectionsLoose(text)
  const lines = joinWrapped(
    blob
      .split(/\r?\n/)
      .flatMap((line) =>
        splitTocRun(
          line
            .replace(/(?:\.\s){2,}\.?/g, '...')
            .replace(/[^\S\t]+/g, ' ')
            .replace(/ ?\t[\t ]*/g, '\t')
            .trim(),
        ),
      ),
  )
  const sections: IngestSection[] = []
  const seen = new Set<string>()
  const addSection = (key: string, entry: IngestSection) => {
    if (seen.has(key)) return
    seen.add(key)
    sections.push(entry)
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const front = line.match(
      /^\*?(Record of (?:Permanent )?Revisions?|Record of Amendments?(?:\s+and\s+List\s+of\s+Revisions)?|List of Effective Pages(?:\s*\([^)]*\))?|List of Effective Sections|Table of Contents|Source of Training Document|Contract Training Partner.{0,80}?)\s*(?:\.{2,}|\t+)\s*([A-Za-z]+-[ivx]+|[ivx]+|\d+-\d+)\s*$/i,
    )
    if (front) {
      const title = front[1].replace(/\.{2,}.*$/, '').trim()
      addSection(`front:${title.toLowerCase()}`, {
        kind: 'front',
        number: null,
        title,
        start: front[2].toLowerCase(),
      })
      continue
    }
    const section = line.match(
      /^(?:Section|Chapter)\s*(\d{1,2})\s*[:.\-–—]?\s+(.+?)\s*(?:\.{2,}|\t+)\s*(\d{1,2}-(?:\d{1,3}|[ivx]+)|\d{1,4})\s*$/i,
    )
    if (section) {
      addSection(`section:${section[1]}`, {
        kind: 'section',
        number: section[1],
        title: section[2].replace(/\.{2,}.*$/, '').trim(),
        start: section[3],
      })
      continue
    }
    const lettered = line.match(
      /^(?:Section|SECTION)\s+([A-Z](?:\s+(?:THRU|thru|THROUGH|through)\s+[A-Z])?)(?![A-Za-z0-9])\s*[:.\-–—]?\s*(.*?)\s*(?:\.{2,}|\t+)\s*([A-Z]{1,3}(?:-[A-Z])?-\d{1,3})\s*$/,
    )
    if (lettered) {
      const number = lettered[1].split(/\s+(?:THRU|THROUGH)\s+/i).join('-').toUpperCase()
      addSection(`section:${number}`, {
        kind: 'section',
        number,
        title: lettered[2].replace(/^[:.\s]+/, '').replace(/\.{2,}.*$/, '').trim(),
        start: lettered[3],
      })
      continue
    }
    const appendix = line.match(
      /^Appendix\s+([A-Z]|\d{1,2})(?![A-Za-z0-9])\s*[:.\-–—]?\s*(.*?)\s*(?:\.{2,}|\t+)\s*([A-Z0-9]{1,3}(?:-[A-Z])?-\d{1,3}|\d{1,4})\s*$/i,
    )
    if (appendix) {
      addSection(`appendix:${appendix[1].toUpperCase()}`, {
        kind: 'appendix',
        number: appendix[1].toUpperCase(),
        title: appendix[2].replace(/\.{2,}.*$/, '').trim(),
        start: appendix[3],
      })
      continue
    }
    // Space-aligned `Chapter N: Title` / `Section N. Title` / `SectionN. Title` headers inside TOC (no trailing page number).
    const chapterHead = line.match(
      /^(?:Chapter|Section)\s*(\d{1,2})\s*[:.\-–—]\s+([A-Za-z][A-Za-z0-9 &,/()'’\-–—]{2,80}?)(?:\s+Page)?$/i,
    )
    if (chapterHead) {
      addSection(`section:${chapterHead[1]}`, {
        kind: 'section',
        number: chapterHead[1],
        title: chapterHead[2].trim(),
        start: `${chapterHead[1]}-1`,
      })
      continue
    }
    // Standalone ALL-CAPS numbered chapter heading inside TOC followed by `<N>-<page>` entries (e.g. `1. OPERATIONAL CONTROL SYSTEM`).
    const standaloneHead = line.match(/^(\d{1,2})\.\s+([A-Z][A-Z0-9 &,/()'’\-–—]{2,70})$/)
    if (standaloneHead && !line.includes('...')) {
      const num = Number(standaloneHead[1])
      const next = lines[i + 1] ?? ''
      if (num <= 35 && new RegExp(`\\b${num}-(?:\\d+|[ivx]+)\\s*$`, 'i').test(next)) {
        addSection(`section:${num}`, {
          kind: 'section',
          number: String(num),
          title: standaloneHead[2].trim(),
          start: `${num}-1`,
        })
        continue
      }
    }
    // Bare top-level numbered chapter in TOC: `1  Company Organization ... 1-1` or `1. INTRODUCTION ... 1-1`
    const bare = line.match(
      /^(\d{1,2})\.?\s+([A-Z][A-Za-z0-9 &,/()'’\-–—]{2,70}?)\s*(?:\.{2,}|\t+)\s*(\d{1,2}-(?:\d{1,3}|[ivx]+)|\d{1,4})\s*$/,
    )
    if (bare) {
      const num = Number(bare[1])
      const title = bare[2].replace(/\.{2,}.*$/, '').trim()
      const start = bare[3]
      const startPrefix = start.includes('-') ? Number(start.split('-')[0]) : null
      // When pages are chapter-prefixed (`1-1`), require the chapter number to match the page prefix so subsection `2. ... 1-1` isn't mistaken for Chapter 2.
      if (num <= 30 && !/^\d/.test(title) && (startPrefix === null || startPrefix === num)) {
        addSection(`section:${num}`, {
          kind: 'section',
          number: String(num),
          title,
          start,
        })
      }
    }
  }
  const hasBody = sections.some((s) => s.kind !== 'front')
  if (hasBody) return sections
  const loose = extractSectionsLoose(text)
  return loose.length ? [...sections, ...loose] : sections
}

function extractSectionsLoose(text: string): IngestSection[] {
  const sections: IngestSection[] = []
  const seen = new Set<string>()
  const add = (key: string, entry: IngestSection) => {
    if (seen.has(key)) return
    seen.add(key)
    sections.push(entry)
  }

  for (const match of text.matchAll(/(?:^|\n)[ \t]*(?:Section|Chapter)\s+(\d{1,2})\s*[:.\-–—]\s+([^\n]+)/gi)) {
    const number = match[1]
    if (Number(number) > 35) continue
    const title = match[2]
      .replace(/(?:\.\s){2,}.*$/, '')
      .replace(/\.{2,}.*$/, '')
      .replace(/\s{2,}.*$/, '')
      .replace(/\s+\d+-\d+\s*$/, '')
      .trim()
    if (!title || title.length > 90 || /^page\b/i.test(title)) continue
    add(`section:${number}`, { kind: 'section', number, title, start: `${number}-1` })
  }
  for (const match of text.matchAll(/(?:^|\n)[ \t]*(?:SECTION|Section)\s+([A-Z])(?![A-Za-z0-9])(?:[ \t]*[:.\-–—][ \t]*([^\n]+))?(?:\s{2,}|$)/g)) {
    const number = match[1].toUpperCase()
    const rawTitle = (match[2] ?? '').replace(/\.{2,}.*$/, '').replace(/\s{2,}.*$/, '').trim()
    const title = rawTitle && rawTitle.length <= 90 ? rawTitle : `Section ${number}`
    add(`section:${number}`, { kind: 'section', number, title, start: `${number}-1` })
  }
  for (const match of text.matchAll(/(?:^|\n)[ \t]*Appendix\s+([A-Z]|\d{1,2})(?![A-Za-z0-9])\s*[:.\-–—]\s+([^\n]+)/gi)) {
    const number = match[1].toUpperCase()
    const title = match[2]
      .replace(/(?:\.\s){2,}.*$/, '')
      .replace(/\.{2,}.*$/, '')
      .replace(/\s{2,}.*$/, '')
      .replace(/\s+[A-Z0-9]+-\d+\s*$/, '')
      .trim()
    if (!title || title.length > 90) continue
    add(`appendix:${number}`, { kind: 'appendix', number, title, start: `${number}-1` })
  }
  return sections
}

function buildRegions(slots: string[], surface: ControlSurface): PaginationRegion[] {
  if (surface === 'rev-only') return [{ name: 'book', scheme: 'none' }]
  if (surface === 'les') return [{ name: 'body', scheme: 'none' }]
  const roman = slots.filter((s) => VALID_ROMAN.has(s))
  const chapter = slots.filter((s) => /^\d+-(?:\d+|[ivx]+)$/i.test(s))
  const letter = slots.filter((s) => /^[A-Z]{1,4}(?:-[A-Z])?-\d+$/i.test(s))
  const regions: PaginationRegion[] = [{ name: 'cover', scheme: 'letter-cover' }]
  if (roman.length) regions.push({ name: 'front-matter', scheme: 'roman-front', slots: roman })
  if (chapter.length) regions.push({ name: 'body', scheme: 'chapter-page' })
  if (letter.length) regions.push({ name: chapter.length ? 'appendix' : 'body', scheme: 'section-page' })
  if (regions.length === 1 && slots.length) regions.push({ name: 'body', scheme: 'running' })
  return regions
}

function normalizeSlot(raw: string): string | null {
  const token = raw.toLowerCase()
  if (VALID_ROMAN.has(token)) return token
  if (/^\d{1,2}-\d{1,3}$/.test(raw)) {
    const [a, b] = raw.split('-').map(Number)
    if (a >= 0 && a <= 40 && b >= 1 && b <= 200) return raw
    return null
  }
  if (/^\d{1,2}-[ivx]{1,5}$/i.test(raw)) {
    const [a, r] = raw.split('-')
    if (Number(a) >= 0 && Number(a) <= 40 && VALID_ROMAN.has(r.toLowerCase())) return `${a}-${r.toLowerCase()}`
    return null
  }
  if (/^[A-Z]{1,4}(?:-[A-Z])?-\d{1,3}$/.test(raw)) return raw
  return null
}

/** "… A-10 Next entry …… A-11" printed on one line: one entry per line. */
function splitTocRun(line: string): string[] {
  return line
    .replace(/((?:\.{2,}|\t+)\s*(?:[A-Z]{1,2}(?:-[A-Z])?-\d+|\d+-\d+|[ivxlc]+|[IVXLC]+))\s+(?=\S)/g, '$1\n')
    .split('\n')
}

function joinWrapped(lines: string[]): string[] {
  const out: string[] = []
  const tocEntry = /^(Section|Chapter|Appendix|\d+\.\d|\d+\.\s|Record of|List of|Table of|Source of|Contract )/i
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line) continue
    if (!line.includes('...') && i + 1 < lines.length && lines[i + 1].includes('...')) {
      const next = lines[i + 1]
      if (!tocEntry.test(next)) {
        out.push(`${line} ${next}`)
        i += 1
        continue
      }
    }
    out.push(line)
  }
  return out
}

function hasHeading(text: string, title: string): boolean {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(^|\\n|\\f)[ \\t]*(?:\\*?[\\dA-Z]+(?:\\.[\\dA-Z]+)*\\.?[ \\t]+)?\\*?${escaped}\\b`, 'i')
  return re.test(text)
}

function pdfToText(file: string): string {
  try {
    return execFileSync(toolPath('pdftotext'), ['-layout', file, '-'], {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('ENOENT')) throw new RepoError(5, 'pdftotext is required for ingest classify.')
    throw new RepoError(5, `pdftotext failed: ${msg}`)
  }
}

function pdfFonts(file: string): string[] {
  try {
    const raw = execFileSync(toolPath('pdffonts'), [file], {
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    })
    return parsePdfFontNames(raw)
  } catch {
    return []
  }
}

function pdfInfo(file: string): { pages: number | null; creator: string | null; producer: string | null } {
  try {
    const raw = execFileSync(toolPath('pdfinfo'), [file], { encoding: 'utf8', windowsHide: true })
    const pages = Number(raw.match(/^Pages:\s+(\d+)/m)?.[1] ?? '') || null
    const creator = raw.match(/^Creator:\s+(.+)$/m)?.[1]?.trim() ?? null
    const producer = raw.match(/^Producer:\s+(.+)$/m)?.[1]?.trim() ?? null
    return { pages, creator, producer }
  } catch {
    return { pages: null, creator: null, producer: null }
  }
}

function dumpManualYaml(catalog: IngestCatalog): string {
  return stringifyYaml(
    {
      id: catalog.id,
      title: catalog.title,
      abbrev: catalog.abbrev,
      control_class: catalog.control_class,
      owner: catalog.owner,
      authority: catalog.authority,
      instrument_required: catalog.instrument_required,
      current_issued: catalog.current_issued,
      next_revision: catalog.next_revision,
      effective: catalog.effective,
      pagination: catalog.pagination,
      lep_slots: catalog.lep_slots,
    },
    { lineWidth: 100 },
  )
}

/**
 * Practice copies get the sample baseline (placeholder instrument and PDF).
 * A real book keeps its source file and says the approving letter is not on file.
 */
function writeBaseline(
  dataRoot: string,
  catalog: IngestCatalog,
  files: string[],
  source?: { path: string; filename: string },
): void {
  const issuesDir = path.join(dataRoot, 'control', 'issues')
  const artifactsDir = path.join(dataRoot, 'artifacts')
  mkdirSync(issuesDir, { recursive: true })
  mkdirSync(artifactsDir, { recursive: true })
  if (source) {
    const artifactRel = `artifacts/${catalog.current_issued}-source${path.extname(source.filename).toLowerCase()}`
    const bytes = readFileSync(source.path)
    writeFileSync(path.join(dataRoot, artifactRel), bytes)
    files.push(artifactRel)
    writeIssue(dataRoot, catalog, files, {
      instrument: {
        type: 'not-on-file',
        authority: catalog.authority,
        file: null,
        sha256: null,
        dated: catalog.effective,
        reference: `Brought in from ${source.filename}; the approving letter is not on file in Revdesk.`,
      },
      manual_artifact: { file: artifactRel, sha256: createHash('sha256').update(bytes).digest('hex') },
      summary: `Baseline brought in from ${source.filename}.`,
    })
    return
  }
  const instrumentsDir = path.join(dataRoot, 'control', 'instruments')
  mkdirSync(instrumentsDir, { recursive: true })

  const instrumentRel = `control/instruments/${catalog.current_issued}-baseline.txt`
  const artifactRel = `artifacts/${catalog.current_issued}.pdf`
  writeFileSync(
    path.join(dataRoot, instrumentRel),
    `Sample baseline instrument for ${catalog.current_issued}. Lorem ipsum dolor sit amet.\n`,
  )
  files.push(instrumentRel)

  const placeholder = path.join(ROOT, 'data', 'artifacts', 'GOM-R13.pdf')
  const artifactAbs = path.join(dataRoot, artifactRel)
  if (existsSync(placeholder) && !existsSync(artifactAbs)) copyFileSync(placeholder, artifactAbs)
  else if (!existsSync(artifactAbs)) writeFileSync(artifactAbs, '')
  files.push(artifactRel)

  writeIssue(dataRoot, catalog, files, {
    instrument: {
      type: catalog.control_class === 'faa-approved' ? 'approval-letter' : 'acceptance-letter',
      authority: catalog.authority,
      file: instrumentRel,
      sha256: INSTRUMENT_SHA,
      dated: catalog.effective,
      reference: `Sample baseline for ${catalog.abbrev}`,
    },
    manual_artifact: { file: artifactRel, sha256: PLACEHOLDER_SHA },
    summary: `Baseline launched revision for the sample ${catalog.abbrev}.`,
  })
}

function writeIssue(
  dataRoot: string,
  catalog: IngestCatalog,
  files: string[],
  record: { instrument: Record<string, unknown>; manual_artifact: Record<string, unknown>; summary: string },
): void {
  const prefix = idPrefix(catalog.id)
  const issue = {
    id: catalog.current_issued,
    kind: 'full',
    state: 'launched',
    manual: catalog.id,
    revision: catalog.revision.number,
    control_class: catalog.control_class,
    supersedes: null,
    change: 'CHG-BASELINE',
    effective: catalog.effective,
    instrument: record.instrument,
    manual_artifact: record.manual_artifact,
    git_tag: `issued/${catalog.abbrev}/${catalog.revision.number}`,
    source_commit: null,
    git_skipped: true,
    incorporated_trs: [],
    launched_at: `${catalog.effective}T00:00:00.000Z`,
    summary: record.summary,
    sections: catalog.leaves.map((leaf) => ({
      id: leafId(prefix, leaf),
      title: leafTitle(leaf),
      rev_last_changed: `R${catalog.revision.number}`,
    })),
  }
  writeFileSync(
    path.join(dataRoot, 'control', 'issues', `${catalog.current_issued}.yaml`),
    stringifyYaml(issue, { lineWidth: 100 }),
  )
  files.push(`control/issues/${catalog.current_issued}.yaml`)
}

function loremBody(leaf: CatalogLeaf, index: number): string {
  const title = leafTitle(leaf)
  if (inferManagedKind(title)) {
    return [`# ${headingLabel(leaf, title)}`, '', 'Automatically managed. Not an author page.', ''].join('\n')
  }
  const lines: string[] = [`# ${headingLabel(leaf, title)}`, '', lorem(index), '']

  const headings = leaf.headings ?? []
  headings.forEach((heading, hIndex) => {
    lines.push(`## ${heading.num} ${heading.title}`, '', lorem(index + hIndex + 3), '')
    if (hIndex === 1) {
      lines.push('1. Curabitur sodales ligula in libero. Sed dignissim lacinia nunc.')
      lines.push('2. Curabitur tortor. Pellentesque nibh. Aenean quam.')
      lines.push('3. In scelerisque sem at dolor. Maecenas mattis.')
      lines.push('')
    }
    if (hIndex === 2) {
      lines.push('| Item | Method | Allowance |')
      lines.push('| --- | --- | --- |')
      lines.push('| Alpha | Lorem ipsum | Nulla |')
      lines.push('| Beta | Dolor sit | Magna |')
      lines.push('| Gamma | Amet elit | Nisi |')
      lines.push('')
    }
    if (hIndex === 3) {
      lines.push(':::note')
      lines.push(lorem(index + 9))
      lines.push(':::')
      lines.push('')
    }
    if (hIndex === 4) {
      lines.push(':::caution')
      lines.push(lorem(index + 10))
      lines.push(':::')
      lines.push('')
    }
    for (const child of heading.children ?? []) {
      lines.push(`### ${child.num} ${child.title}`, '', lorem(index + hIndex + 11), '')
    }
  })

  if (headings.length === 0) {
    lines.push(lorem(index + 4), '')
    if (index % 4 === 0) {
      lines.push(':::warning')
      lines.push(lorem(index + 5))
      lines.push(':::')
      lines.push('')
    }
  }
  return lines.join('\n')
}

function lorem(n: number): string {
  return LOREM[Math.abs(n) % LOREM.length]
}

function leafTitle(leaf: CatalogLeaf): string {
  if (leaf.kind === 'section') return leaf.title ? `Section ${leaf.number} — ${leaf.title}` : `Section ${leaf.number}`
  if (leaf.kind === 'appendix') return leaf.title ? `Appendix ${leaf.number} — ${leaf.title}` : `Appendix ${leaf.number}`
  return leaf.title
}

function headingLabel(leaf: CatalogLeaf, title: string): string {
  if (leaf.kind === 'section') return `Section ${leaf.number}: ${leaf.title}`
  if (leaf.kind === 'appendix') return `Appendix ${leaf.number}: ${leaf.title}`
  return title
}

function leafId(prefix: string, leaf: CatalogLeaf): string {
  if (leaf.id) return leaf.id
  if (leaf.kind === 'section') return `${prefix}-${slug(String(leaf.number))}`
  if (leaf.kind === 'appendix') return `${prefix}-${String(leaf.number).toLowerCase()}`
  const map: Record<string, string> = {
    'Record of Revision': 'ror',
    'List of Effective Pages': 'lep',
    'List of Effective Sections': 'les',
    'Table of Contents': 'toc',
    'Source of Training Document': 'source',
    'Contract Training Partner – Training Center Information': 'ctp',
  }
  return `${prefix}-${map[leaf.title] ?? inferManagedKind(leaf.title) ?? (slug(leaf.title).slice(0, 24).replace(/-+$/, '') || 'leaf')}`
}

function leafFilename(index: number, leaf: CatalogLeaf): string {
  const n = String(index * 10).padStart(3, '0')
  if (leaf.kind === 'section') {
    const number = /^\d+$/.test(String(leaf.number)) ? String(leaf.number).padStart(2, '0') : slug(String(leaf.number))
    return `${n}-section-${number}${leaf.title ? `-${slug(leaf.title)}` : ''}.md`
  }
  if (leaf.kind === 'appendix') {
    return `${n}-appendix-${String(leaf.number).toLowerCase()}${leaf.title ? `-${slug(leaf.title)}` : ''}.md`
  }
  return `${n}-${slug(leaf.title) || 'leaf'}.md`
}

function idPrefix(manualId: string): string {
  if (manualId === 'gom-lep') return 'gomlep'
  return manualId
}

function manualFromCatalog(catalog: IngestCatalog): ManualRecord {
  return {
    id: catalog.id,
    title: catalog.title,
    abbrev: catalog.abbrev,
    control_class: catalog.control_class,
    control: catalog.control_class,
    owner: catalog.owner,
    authority: catalog.authority,
    instrument_required: catalog.instrument_required,
    current_issued: catalog.current_issued,
    next_revision: catalog.next_revision,
    effective: catalog.effective,
    pagination: catalog.pagination,
    lep_slots: catalog.lep_slots,
  }
}

function summariesFromCatalog(catalog: IngestCatalog): SectionSummary[] {
  const prefix = idPrefix(catalog.id)
  const revLabel = `R${catalog.revision.number}`
  return catalog.leaves.map((leaf, index) => {
    const title = leafTitle(leaf)
    return {
      id: leafId(prefix, leaf),
      title,
      rev_last_changed: revLabel,
      path: `manuals/${catalog.id}/sections/${leafFilename(index, leaf)}`,
      filename: leafFilename(index, leaf),
      open_change: null,
      managed: inferManagedKind(title),
      lep_start: leaf.start,
    }
  })
}

function slug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

function yamlPlain(value: string): string {
  if (/[:#{}[\],&*?]|^\s|\s$/.test(value)) return JSON.stringify(value)
  return value
}

function toRoman(n: number): string {
  const map: Array<[number, string]> = [
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ]
  let out = ''
  let rest = n
  for (const [value, glyph] of map) {
    while (rest >= value) {
      out += glyph
      rest -= value
    }
  }
  return out
}

function materializeSource(input: IngestApplyInput): { path: string; filename: string; cleanup?: string } {
  if (input.file?.trim()) {
    const abs = path.resolve(input.file)
    if (!existsSync(abs)) throw new RepoError(3, `Source ${input.file} not found.`)
    return { path: abs, filename: path.basename(abs) }
  }
  const filename = path.basename((input.filename ?? '').trim())
  if (!filename) throw new RepoError(2, 'filename is required.')
  if (!input.bytes?.length) throw new RepoError(2, 'content is required.')
  const ext = path.extname(filename).toLowerCase()
  if (ext !== '.pdf' && ext !== '.txt' && ext !== '.docx') {
    throw new RepoError(2, 'Ingest accepts a Word file (.docx), a PDF, or a text file.')
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'revdesk-ingest-'))
  const dest = path.join(dir, filename.replace(/[^a-zA-Z0-9._-]+/g, '_'))
  writeFileSync(dest, input.bytes)
  return { path: dest, filename, cleanup: dir }
}

function ensureLibraryGitConfig(dataRoot: string): void {
  const attributes = path.join(dataRoot, '.gitattributes')
  if (!existsSync(attributes)) {
    mkdirSync(dataRoot, { recursive: true })
    writeFileSync(attributes, LIBRARY_GITATTRIBUTES)
  }
  const file = path.join(dataRoot, '.revdesk', 'git.yaml')
  if (existsSync(file)) return
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, LIBRARY_GIT_YAML)
}

function leavesFromReport(report: IngestClassification): CatalogLeaf[] {
  if (!report.sections.length) {
    return [{ kind: 'section', number: '1', title: 'Body', start: '1-1', headings: [] }]
  }
  return report.sections.map((section) => ({
    kind: section.kind,
    number: section.number,
    title: scrub(section.title),
    start:
      section.start ??
      (section.kind === 'appendix'
        ? `${section.number ?? 'A'}-1`
        : section.kind === 'section'
          ? `${section.number ?? '1'}-1`
          : 'i'),
    headings: [],
  }))
}

function genericTitle(filename: string): string {
  const stem = scrub(filename)
    .replace(/\.[^.]+$/, '')
    .replace(/revision\s*\d+/gi, '')
    .replace(/[_-]+/g, ' ')
    .trim()
  return stem || 'Manual'
}

function abbrevFrom(title: string): string {
  const letters = title
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word[0] ?? '')
    .join('')
    .toUpperCase()
    .slice(0, 6)
  return letters || 'MAN'
}

function isoFromRevDate(raw: string | null): string | null {
  if (!raw) return null
  const text = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const dmyDash = text.match(/^(\d{1,2})-([A-Za-z]{3})[A-Za-z]*-(\d{2,4})$/)
  if (dmyDash) {
    const month = MONTHS[dmyDash[2].toLowerCase()]
    const year = dmyDash[3].length === 2 ? `20${dmyDash[3]}` : dmyDash[3]
    if (month) return `${year}-${month}-${dmyDash[1].padStart(2, '0')}`
  }
  const dmySpace = text.match(/^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{4})$/)
  if (dmySpace) {
    const month = MONTHS[dmySpace[2].toLowerCase()]
    if (month) return `${dmySpace[3]}-${month}-${dmySpace[1].padStart(2, '0')}`
  }
  const mdyWords = text.match(/^([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{4})$/)
  if (mdyWords) {
    const month = MONTHS[mdyWords[1].toLowerCase()]
    if (month) return `${mdyWords[3]}-${month}-${mdyWords[2].padStart(2, '0')}`
  }
  const mdySlash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/)
  if (mdySlash) {
    const year = mdySlash[3].length === 2 ? `20${mdySlash[3]}` : mdySlash[3]
    return `${year}-${mdySlash[1].padStart(2, '0')}-${mdySlash[2].padStart(2, '0')}`
  }
  return null
}

function scrub(value: string): string {
  return value.replace(OPERATOR_PROSE, 'Sample').replace(/\s+/g, ' ').trim()
}
