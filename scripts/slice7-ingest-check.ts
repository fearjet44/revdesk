import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyIngest, classifyFromText, matchGoldCatalog, classifySource } from '../server/ingest.ts'
import { dumpConfig, loadDeskConfig, saveDeskConfig } from '../server/config.ts'
import { RepoError } from '../server/repo.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failed = 0

function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`ok ${label}`)
  else {
    failed += 1
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

function listing(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
}

async function refuses(label: string, run: () => unknown, status: number, text: string, root: string) {
  const before = listing(root)
  try {
    await run()
    check(label, false, 'did not throw')
  } catch (error) {
    check(
      label,
      error instanceof RepoError && error.status === status && error.message.includes(text),
      error instanceof Error ? `${(error as RepoError).status} ${error.message}` : String(error),
    )
  }
  check(`${label}: wrote nothing`, JSON.stringify(listing(root)) === JSON.stringify(before))
}

const dir = mkdtempSync(path.join(tmpdir(), 'revdesk-slice7-'))
const fixture = path.join(ROOT, 'fixtures', 'ingest', 'samples', 'nimbl-lep.txt')
const bytes = readFileSync(fixture)

try {
  const classified = await classifySource(fixture)
  check('gold match nimbl-lep', matchGoldCatalog(classified) === 'gom-lep')

  const viaFile = await applyIngest({ file: fixture, bodies: 'practice' }, dir)
  check('file ingest gold', viaFile.matched_gold && viaFile.id === 'gom-lep')
  check('file ingest sections', viaFile.sections > 10)

  check('practice result says practice', viaFile.bodies === 'practice')
  const viaBytes = await applyIngest({ filename: 'nimbl-lep.txt', bytes, bodies: 'practice', replace: true }, dir)
  check('bytes ingest gold', viaBytes.matched_gold && viaBytes.id === 'gom-lep')
  const sectionFile = viaBytes.files.find((file) => file.includes('section-01'))
  check('wrote section-01', Boolean(sectionFile))
  if (sectionFile) {
    const body = readFileSync(path.join(dir, sectionFile), 'utf8')
    check('lorem not operator prose', !/Premier Air Charter|Palomar Airport/i.test(body))
    check('lorem body', /lorem ipsum/i.test(body))
  }

  const gold = path.join(dir, 'manuals', 'gom-lep')
  const stale = path.join(gold, 'sections', 'stale-leaf.md')
  const goldSections = readdirSync(path.join(gold, 'sections')).length
  writeFileSync(stale, 'stale\n')
  await applyIngest({ file: fixture, bodies: 'practice', replace: true }, dir)
  check('replace drops stale leaves', !existsSync(stale))
  check('replace rewrites the same leaves', readdirSync(path.join(gold, 'sections')).length === goldSections)

  // Guard 1: the in-repo sample library takes no source text.
  const sample = path.join(ROOT, 'data')
  await refuses('sample library guard', () => applyIngest({ file: fixture }, sample), 4, 'practice library that ships with Revdesk', sample)
  await refuses(
    'sample library guard (inside data/)',
    () => applyIngest({ file: fixture, bodies: 'source' }, path.join(sample, 'manuals')),
    4,
    'practice library that ships with Revdesk',
    sample,
  )

  // Guard 2: no silent overwrite.
  await refuses(
    'overwrite guard (practice)',
    () => applyIngest({ file: fixture, bodies: 'practice' }, dir),
    4,
    'A manual with id gom-lep is already in this library. Choose replace',
    dir,
  )

  // Guard 3: history blocks replace.
  const history = async (name: string, files: Record<string, string>) => {
    const lib = mkdtempSync(path.join(tmpdir(), `revdesk-slice7-${name}-`))
    try {
      await applyIngest({ file: fixture, bodies: 'practice' }, lib)
      for (const [rel, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(lib, rel)), { recursive: true })
        writeFileSync(path.join(lib, rel), text)
      }
      await refuses(
        `history guard (${name})`,
        () => applyIngest({ file: fixture, bodies: 'practice', replace: true }, lib),
        4,
        'Manual gom-lep has changes or launches since it was brought in',
        lib,
      )
    } finally {
      rmSync(lib, { recursive: true, force: true })
    }
  }
  await history('change', { 'control/changes/CHG-2026-900.yaml': 'id: CHG-2026-900\nmanual: gom-lep\n' })
  await history('tr', { 'control/trs/GOML-R11-TR1.yaml': 'id: GOML-R11-TR1\nmanual: gom-lep\n' })
  await history('launch', { 'control/issues/GOML-R12.yaml': 'id: GOML-R12\nmanual: gom-lep\nchange: CHG-2026-901\n' })
  const otherLib = mkdtempSync(path.join(tmpdir(), 'revdesk-slice7-other-'))
  try {
    await applyIngest({ file: fixture, bodies: 'practice' }, otherLib)
    mkdirSync(path.join(otherLib, 'control', 'changes'), { recursive: true })
    writeFileSync(path.join(otherLib, 'control', 'changes', 'CHG-2026-902.yaml'), 'id: CHG-2026-902\nmanual: tp\n')
    await applyIngest({ file: fixture, bodies: 'practice', replace: true }, otherLib)
    check('another manual\'s history does not block replace', true)
  } finally {
    rmSync(otherLib, { recursive: true, force: true })
  }

  // Guard 4 + gold: source text never takes the sanitized map; a text or PDF export stops here (.docx only).
  const fresh = mkdtempSync(path.join(tmpdir(), 'revdesk-slice7-source-'))
  try {
    check('source classify still matches gold (guard is in apply)', matchGoldCatalog(classified) === 'gom-lep')
    await refuses(
      'source text from a text export is refused',
      () => applyIngest({ file: fixture }, fresh),
      5,
      'Bring in a PDF by exporting it to Word first (Acrobat: Export PDF → Word). Native PDF import is not built yet.',
      fresh,
    )
    await refuses(
      'source text from a text export is refused (bytes)',
      () => applyIngest({ filename: 'nimbl-lep.txt', bytes, bodies: 'source' }, fresh),
      5,
      'Native PDF import is not built yet',
      fresh,
    )
    await refuses(
      'practice copy of a Word file is refused',
      () => applyIngest({ filename: 'book.docx', bytes: Buffer.from('x'), bodies: 'practice' }, fresh),
      2,
      'A practice copy takes a PDF or a text export',
      fresh,
    )
  } finally {
    rmSync(fresh, { recursive: true, force: true })
  }

  try {
    await applyIngest({ filename: 'book.doc', bytes: Buffer.from('x') }, dir)
    check('rejects non pdf/txt', false)
  } catch (error) {
    check('rejects non pdf/txt', error instanceof RepoError && error.status === 2)
  }

  const yaml = dumpConfig({ remote: 'https://github.com/fearjet44/test-manual-repo.git' })
  check('config yaml key', yaml.includes('remote: https://github.com/fearjet44/test-manual-repo.git'))
  check('config yaml not json', !yaml.trim().startsWith('{'))

  // Generalized non-Nimbl classifier coverage (#53) — synthetic texts only.
  const src = (filename: string) => ({ filename, pages: 100, creator: null, producer: null })

  // 1. GOM mentioning "training program" in body stays gom; LEP max-rev beats footer majority.
  const gomMaxRev = classifyFromText(
    [
      'GENERAL OPERATIONS MANUAL',
      'Example Air Charter',
      '\fList of Effective Pages',
      'Page       Revision     Date',
      'i          Rev 21       15-May-2024',
      '1-1        Rev 20       01-Jan-2023',
      '1-2        Rev 20       01-Jan-2023',
      '1-3        Rev 20       01-Jan-2023',
      '\fTable of Contents',
      'Section 1: General .................................. 1-1',
      '\fSection 1: General',
      'Pilots must complete the FAA-approved flight training program before line duty.',
    ].join('\n'),
    src('sample-gom.pdf'),
  )
  check('classify: GOM with body training mention stays gom', gomMaxRev.kind_guess === 'gom')
  check('classify: GOM defaults faa-accepted', gomMaxRev.control_class_guess === 'faa-accepted')
  check('classify: LEP max-rev beats majority', gomMaxRev.revision.number === 21 && gomMaxRev.revision.date === '15-May-2024')
  check('classify: Rev N LEP slots extracted', gomMaxRev.lep_slots.includes('1-1') && gomMaxRev.lep_slots.includes('1-3'))

  // 2a. IOM with LES and ROR inside opening 3500 chars: cover cutoff stops before ROR so max ROR rev wins.
  const iomLes = classifyFromText(
    [
      'International Operations Procedures Manual',
      'Sample Aviation',
      '\fRecord of Revision',
      'Revision No.   Date',
      'Original       14-Mar-2008',
      'Revision 1     18-Jun-2008',
      'Revision 11    16-Sep-2022',
      '\fList of Effective Sections',
      'Preface        Revision 11    16-Sep-2022',
      '\fTable of Contents',
      'Section 1: Organization ............................ 1-1',
    ].join('\n'),
    src('sample-iom.pdf'),
  )
  check('classify: IOPM classifies as iom', iomLes.kind_guess === 'iom' && iomLes.control_class_guess === 'faa-accepted')
  check('classify: LES surface', iomLes.control_surface === 'les')
  check('classify: ROR max rev wins over first ROR row', iomLes.revision.number === 11 && iomLes.revision.date === '16-Sep-2022')
  check('classify: IOM TOC section found', iomLes.sections.some((s) => s.kind === 'section' && s.number === '1'))

  // 2b. Undated prose "Revision 3" in body never beats dated LES "Reissue 1".
  const iomReissue = classifyFromText(
    [
      'International Operations Manual',
      'Sample Aviation',
      '\fList of Effective Sections',
      'Preface        Reissue 1      02-Oct-2023',
      '\fTable of Contents',
      'Section 1: Compliance .............................. 1-1',
      '\fSection 1: Compliance',
      'Refer to Revision 3 of the advisory circular for oceanic guidance.',
    ].join('\n'),
    src('sample-iom-reissue.pdf'),
  )
  check(
    'classify: dated LES Reissue 1 beats undated body Revision 3',
    iomReissue.revision.number === 1 &&
      iomReissue.revision.label === 'Reissue 1' &&
      iomReissue.revision.date === '02-Oct-2023',
  )

  // 3. Unknown manual mentioning "training program" later stays unknown; Amendment label & Record of Amendments work.
  const auditManual = classifyFromText(
    [
      'Flight Operations Quality Assurance and Internal Audit Manual',
      'Amendment 20',
      'Effective: 25-Mar-2024',
      '\fRecord of Amendments',
      'Amendment No. 20   25-Mar-2024',
      '\fList of Effective Pages',
      'i     Amendment No. 20   25-Mar-2024',
      '1-1   Amendment No. 20   25-Mar-2024',
      '\fSection 1: Audits',
      'Audit findings may recommend updates to the training program.',
    ].join('\n'),
    src('sample-audit.pdf'),
  )
  check('classify: non-GOM/IOM/TP stays unknown', auditManual.kind_guess === 'unknown' && auditManual.control_class_guess === null)
  check('classify: Amendment label + date', auditManual.revision.number === 20 && auditManual.revision.label === 'Amendment 20')
  check('classify: Amendment No. LEP slots', auditManual.lep_slots.includes('i') && auditManual.lep_slots.includes('1-1'))

  // 4. Numbered front-matter headings (0.2 LEP, 0.3 TOC), 2-col Chapter/Page/Rev/Date table, wrapped TOC.
  const numberedFront = classifyFromText(
    [
      'General Operations Manual',
      'Rev: 47   Date: 2023-06-16',
      '\f0.2 List of Effective Pages',
      'Chapter   Page   Revision   Date        Chapter   Page   Revision   Date',
      '0         1      47         2023-06-16  1         17     46         2023-03-22',
      '0         2      47         2023-06-16  1         18     46         2023-03-22',
      '\f0.3 Table of Contents',
      '0   Preface',
      '    ................................................. 0-1',
      '1   Company Administration',
      '    ................................................. 1-1',
    ].join('\n'),
    src('sample-numbered.pdf'),
  )
  check('classify: numbered 0.2 LEP detected', numberedFront.control_surface === 'lep')
  check('classify: ISO date + Rev: 47', numberedFront.revision.number === 47 && numberedFront.revision.date === '2023-06-16')
  check(
    'classify: 2-column Chapter/Page table parses both columns',
    ['0-1', '0-2', '1-17', '1-18'].every((slot) => numberedFront.lep_slots.includes(slot)),
  )
  check(
    'classify: numbered 0.3 TOC with wrapped leaders',
    numberedFront.sections.some((s) => s.number === '0' && s.title === 'Preface') &&
      numberedFront.sections.some((s) => s.number === '1' && s.title === 'Company Administration'),
  )

  // 5. Revision 0 + Rev-0 two-column LEP + standalone ALL-CAPS headings + spaced dot leaders + subsection guard.
  const revZero = classifyFromText(
    [
      'General Operations Manual',
      'Revision 0   02/15/24',
      '\fLIST OF EFFECTIVE PAGES',
      'Page   Revision   Date        Page   Revision   Date',
      '1-i    Rev-0      02/15/24    2-1    Rev-0      02/15/24',
      '1-1    Rev-0      02/15/24    2-2    Rev-0      02/15/24',
      '\fCONTENTS',
      '1. OPERATIONAL CONTROL SYSTEM',
      '1. GENERAL . . . . . . . . . . . . 1-1',
      '2. RESPONSIBILITIES . . . . . . . 1-1',
      '2. DUTIES AND AUTHORITY',
      '1. OVERVIEW . . . . . . . . . . . 2-1',
    ].join('\n'),
    src('sample-rev0.pdf'),
  )
  check('classify: Revision 0 preserved', revZero.revision.number === 0 && revZero.revision.date === '02/15/24')
  check(
    'classify: Rev-0 LEP slots including section-roman',
    ['1-i', '1-1', '2-1', '2-2'].every((slot) => revZero.lep_slots.includes(slot)),
  )
  check(
    'classify: standalone ALL-CAPS chapter headings without subsection collision',
    revZero.sections.some((s) => s.number === '1' && s.title === 'OPERATIONAL CONTROL SYSTEM') &&
      revZero.sections.some((s) => s.number === '2' && s.title === 'DUTIES AND AUTHORITY'),
  )

  // 6. R-N LEP status with Section R page slots (R-130), mid-LEP TOC subheader, and Rev 0-8 range rejection.
  const rStatus = classifyFromText(
    [
      'General Operations Manual',
      'Note: Rev 0-8: archived in legacy binder.',
      '\fLIST OF EFFECTIVE PAGES',
      'PAGE     STATUS   DATE',
      'INT-1    R-2      26-FEB-2008',
      'TABLE OF CONTENTS (TOC)',
      'TOC-1    R-36     06 OCT 2023',
      'R-130    R-36     06 OCT 2023',
      '\fTABLE OF CONTENTS',
      'SECTION A',
      'General                          A-1',
    ].join('\n'),
    src('sample-r-status.pdf'),
  )
  check(
    'classify: R-36 beats Rev 0-8 range and ignores R-130 page slot',
    rStatus.revision.number === 36 && rStatus.revision.date === '06 OCT 2023',
  )
  check(
    'classify: mid-LEP TOC subheader does not truncate LEP slots',
    ['INT-1', 'TOC-1', 'R-130'].every((slot) => rStatus.lep_slots.includes(slot)),
  )

  // 7a. Date-before-revision LEP (`Page  Date  Change`).
  const dateFirstLep = classifyFromText(
    [
      'General Operations Manual',
      'Rev 50 — November 02, 2022',
      '\fLIST OF EFFECTIVE PAGES',
      'Page       Date        Change',
      '0-1        11/02/22    50 - Revision',
      '1-1        11/02/22    50 - Revision',
    ].join('\n'),
    src('sample-date-first.pdf'),
  )
  check(
    'classify: Date-before-Rev LEP rows + Month DD, YYYY cover date',
    dateFirstLep.revision.number === 50 &&
      dateFirstLep.revision.date === 'November 02, 2022' &&
      dateFirstLep.lep_slots.includes('0-1') &&
      dateFirstLep.lep_slots.includes('1-1'),
  )

  // 7b. Range-style LEP + `Section1.` (no space) + numeric `Appendix 1`.
  const rangeLep = classifyFromText(
    [
      'General Operations Manual',
      'Revision 43   1/30/2024',
      '\fList of Effective Pages',
      'Section           Page         Revision   Date',
      '1 Introduction    1-1 to 1-4   43         1/30/2024',
      '\fTable of Contents',
      'Section1. Duties and Responsibilities',
      'Appendix 1: Forms .................................. A1-1',
    ].join('\n'),
    src('sample-range-lep.pdf'),
  )
  check(
    'classify: range LEP expands 1-1..1-4',
    ['1-1', '1-2', '1-3', '1-4'].every((slot) => rangeLep.lep_slots.includes(slot)),
  )
  check(
    'classify: Section1. without space and numeric Appendix 1',
    rangeLep.sections.some((s) => s.kind === 'section' && s.number === '1' && s.title === 'Duties and Responsibilities') &&
      rangeLep.sections.some((s) => s.kind === 'appendix' && s.number === '1' && s.title === 'Forms'),
  )

  // 8. Practice ingest of an IOM synthesizes iom/IOM catalog and normalizes MM/DD/YY date.
  const iomLib = mkdtempSync(path.join(tmpdir(), 'revdesk-slice7-iom-'))
  try {
    const iomTxt = [
      'International Operations Manual',
      'Revision 2   02/15/24',
      '\fList of Effective Sections',
      'Preface   Revision 2   02/15/24',
      '\fTable of Contents',
      'Section 1: International Procedures ................ 1-1',
    ].join('\n')
    const iomRes = await applyIngest(
      { filename: 'sample-iom.txt', bytes: Buffer.from(iomTxt, 'utf8'), bodies: 'practice' },
      iomLib,
    )
    const manualYaml = readFileSync(path.join(iomLib, 'manuals', 'iom', 'manual.yaml'), 'utf8')
    check('ingest: IOM synthesizes id iom / abbrev IOM', iomRes.id === 'iom' && iomRes.abbrev === 'IOM')
    check('ingest: MM/DD/YY date normalized to ISO', manualYaml.includes('effective: 2024-02-15'))
  } finally {
    rmSync(iomLib, { recursive: true, force: true })
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const xdg = mkdtempSync(path.join(tmpdir(), 'revdesk-slice7-cfg-'))
process.env.XDG_CONFIG_HOME = xdg
try {
  const file = saveDeskConfig({ remote: '' })
  check('saves user config', file.endsWith('revdesk/config.yaml'))
  check('empty remote loads solo', loadDeskConfig().remote === '')
  saveDeskConfig({ remote: 'https://example.invalid/manuals.git' })
  check('remote roundtrip', loadDeskConfig().remote === 'https://example.invalid/manuals.git')
} finally {
  rmSync(xdg, { recursive: true, force: true })
}

if (failed) process.exit(1)
console.log('slice7 ingest checks passed')
