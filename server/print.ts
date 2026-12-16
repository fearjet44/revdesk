import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { parseSection, type JSONContent } from '../src/schema/markdown.ts'
import { htmlHasMermaid, servePrintDir, stageMermaidAssets, withMermaidBoot } from './mermaid.ts'
import {
  applyCounts,
  effectivePages,
  formatPageRev,
  parseRevNumber,
  seedLedger,
  type BookLedger,
} from './ledger.ts'
import { paperCalloutStyle, stepMarkerCss, type DocTheme } from './theme.ts'
import { RepoError } from './repo.ts'
import { toolPath } from './tools.ts'
import type { ManualRecord, SectionFile, SectionSummary } from './types.ts'

const execFileAsync = promisify(execFile)

export type FigureResolver = (src: string) => { bytes: Buffer; mime: string } | null

export type PdfKind = 'reference' | 'regulator'

export type IssuedBook = {
  manual: ManualRecord
  theme: DocTheme
  files: SectionFile[]
  ledger?: BookLedger | null
}

export type LedgerPersist = {
  persistLedger: (ledger: BookLedger) => void
  rehydrate: () => IssuedBook
}

export type RenderedPdf = {
  bytes: Buffer
  filename: string
  watermark: string | null
}

/** Header stamp on every downloaded / viewed PDF except the regulator copy. */
export function referenceWatermark(at: Date): string {
  const y = at.getUTCFullYear()
  const mo = String(at.getUTCMonth() + 1).padStart(2, '0')
  const d = String(at.getUTCDate()).padStart(2, '0')
  const hh = String(at.getUTCHours()).padStart(2, '0')
  const mm = String(at.getUTCMinutes()).padStart(2, '0')
  return `Reference Only - This is not a controlled copy - Downloaded: ${y}-${mo}-${d} ${hh}:${mm} UTC`
}

export function pdfFilename(manual: ManualRecord, kind: PdfKind): string {
  const rev = manual.current_issued ?? `${manual.abbrev}-draft`
  return kind === 'regulator' ? `${rev}.pdf` : `${rev}-reference.pdf`
}

export function buildManualHtml(
  book: IssuedBook,
  opts: { kind: PdfKind; downloadedAt?: Date; paged?: boolean; figure?: FigureResolver },
): { html: string; watermark: string | null } {
  const at = opts.downloadedAt ?? new Date()
  const watermark = opts.kind === 'reference' ? referenceWatermark(at) : null
  const vars = paperCalloutStyle(book.theme)
  const varBlock = Object.entries(vars)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n')
  const sections = book.files
    .map((file) => {
      const parsed = parseSection(file.markdown)
      return `<article class="leaf">
  <h1 class="leaf-title">${escapeHtml(parsed.meta.title)}</h1>
  <p class="leaf-meta">${escapeHtml(parsed.meta.id)} · rev last changed ${escapeHtml(parsed.meta.rev_last_changed)}</p>
  ${renderNode(parsed.doc, opts.figure)}
</article>`
    })
    .join('\n')
  const issued = book.manual.current_issued ?? '(never launched)'
  const stampMeta = watermark
    ? `<meta name="revdesk-watermark" content="${escapeHtml(watermark)}">`
    : ''
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(book.manual.abbrev)} ${escapeHtml(issued)}</title>
${stampMeta}
<style>
:root {
${varBlock}
}
@page {
  size: letter;
  margin: ${opts.kind === 'reference' ? '0.95in 0.7in 0.7in 0.7in' : '0.7in'};
}
html, body {
  margin: 0;
  background: var(--paper);
  color: var(--paper-ink);
  font-family: var(--paper-body);
  font-size: 11pt;
  line-height: 1.45;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.cover {
  margin-bottom: 28pt;
}
.cover .kicker {
  margin: 0 0 8pt;
  font-family: ui-monospace, "IBM Plex Mono", monospace;
  font-size: 9pt;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #5c574c;
}
.cover h1 {
  margin: 0 0 8pt;
  font-family: var(--paper-heading);
  font-size: 22pt;
  font-weight: 600;
}
.cover .lede {
  margin: 0;
  color: #5c574c;
  font-size: 10pt;
}
.leaf {
  break-before: page;
}
.leaf:first-of-type { break-before: ${opts.paged ? 'page' : 'auto'}; }
.leaf-title {
  margin: 0 0 6pt;
  padding-bottom: 6pt;
  border-bottom: 0.6pt solid var(--paper-rule);
  font-family: var(--paper-heading);
  font-size: 16pt;
  font-weight: 600;
}
.leaf-meta {
  margin: 0 0 14pt;
  font-family: ui-monospace, "IBM Plex Mono", monospace;
  font-size: 8.5pt;
  color: #5c574c;
}
.ProseMirror h1,
.ProseMirror h2,
.ProseMirror h3,
.ProseMirror h4,
.ProseMirror h5 {
  font-family: var(--paper-heading);
  letter-spacing: 0.02em;
  margin: 1.1em 0 0.4em;
  break-after: avoid;
}
.ProseMirror h1 { font-size: 16pt; }
.ProseMirror h2 { font-size: 13pt; }
.ProseMirror h3 { font-size: 11.5pt; }
.ProseMirror h4 { font-size: 11pt; }
.ProseMirror h5 { font-size: 10pt; }
.ProseMirror p { margin: 0 0 0.8em; }
.ProseMirror u { text-decoration: underline; text-underline-offset: 2px; }
.ProseMirror ol {
  list-style: none;
  margin: 0 0 1em;
  padding-left: 1.85em;
  counter-reset: step;
}
.ProseMirror ol ol { margin: 0.15em 0 0.35em; }
.ProseMirror li { position: relative; margin: 0.25em 0; counter-increment: step; }
.ProseMirror li > p { margin: 0 0 0.35em; }
.ProseMirror li > p:last-child { margin-bottom: 0; }
.ProseMirror ul {
  list-style: disc;
  margin: 0 0 1em;
  padding-left: 1.85em;
}
.ProseMirror ul ul { margin: 0.15em 0 0.35em; list-style: circle; }
.ProseMirror ul ul ul { list-style: square; }
.ProseMirror ul ul ul ul { list-style: disc; }
.ProseMirror ul ul ul ul ul { list-style: circle; }
.ProseMirror ul > li { counter-increment: none; }
.ProseMirror ol > li::before {
  content: counter(step) ".";
  position: absolute;
  left: -1.85em;
  width: 1.7em;
  text-align: right;
  white-space: nowrap;
}
.ProseMirror table {
  border-collapse: collapse;
  width: 100%;
  margin: 0 0 1em;
  font-size: 10pt;
}
.ProseMirror th, .ProseMirror td {
  border: 0.6pt solid #b7ae9a;
  padding: 5pt 7pt;
  vertical-align: top;
}
.ProseMirror th { font-weight: 600; }
.callout {
  border: 0.6pt solid #b7ae9a;
  border-left-width: 5pt;
  padding: 8pt 10pt 2pt;
  margin: 0 0 1em;
}
.callout::before {
  content: attr(data-callout);
  display: block;
  font-family: ui-monospace, "IBM Plex Mono", monospace;
  font-size: 8pt;
  letter-spacing: 0.14em;
  font-weight: 700;
  margin-bottom: 5pt;
  text-transform: uppercase;
}
.callout-note { border-left-color: var(--note); }
.callout-caution { border-left-color: var(--caution); }
.callout-warning { border-left-color: var(--alert); }
.mermaid-figure {
  margin: 0 0 1em;
  padding: 8pt;
  border: 0.6pt solid #b7ae9a;
  background: #fff;
  break-inside: avoid;
}
.figure { margin: 0 auto 1em; text-align: center; break-inside: avoid; }
.figure img { display: block; max-width: 100%; height: auto; margin: 0 auto; }
.figure figcaption { margin-top: 3pt; font-size: 9pt; text-align: center; }
.figure-missing { padding: 10pt; border: 0.6pt solid #b7ae9a; font-size: 9pt; }
.mermaid-figure .mermaid { margin: 0; }
.mermaid-figure svg { display: block; max-width: 100%; height: auto; margin: 0 auto; }
${stepMarkerCss(book.theme.steps.markers)}
</style>
</head>
<body class="${opts.kind}">
${opts.paged
    ? ''
    : `<header class="cover">
  <p class="kicker">${escapeHtml(book.manual.abbrev)} · ${escapeHtml(book.manual.control_class)} · ${escapeHtml(issued)}</p>
  <h1>${escapeHtml(book.manual.title)}</h1>
  <p class="lede">${opts.kind === 'reference'
    ? 'Reference PDF. This is not a controlled copy. The issued electronic manual in Revdesk is the controlled copy.'
    : 'Of-record PDF for regulator signature. Not for crew distribution.'}</p>
</header>`}
${sections}
</body>
</html>`
  return { html, watermark }
}

export function chromePdfArgs(pdfPath: string, targetUrl: string, mermaid: boolean): string[] {
  const noSandbox = process.env.REVDESK_CHROME_NO_SANDBOX === '1'
  return [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-pdf-header-footer',
    ...(noSandbox ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    ...(mermaid ? ['--virtual-time-budget=20000'] : []),
    `--print-to-pdf=${pdfPath}`,
    targetUrl,
  ]
}

export async function htmlToPdf(html: string): Promise<Buffer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'revdesk-pdf-'))
  const htmlPath = path.join(dir, 'manual.html')
  const pdfPath = path.join(dir, 'manual.pdf')
  const mermaid = htmlHasMermaid(html)
  writeFileSync(htmlPath, mermaid ? withMermaidBoot(html) : html)
  let close: (() => Promise<void>) | null = null
  try {
    if (mermaid) stageMermaidAssets(dir)
    const target = mermaid ? await servePrintDir(dir) : { url: htmlPath, close: async () => {} }
    close = target.close
    try {
      await execFileAsync(toolPath('chrome'), chromePdfArgs(pdfPath, target.url, mermaid), {
        timeout: mermaid ? 90_000 : 60_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (!existsSync(pdfPath)) {
        if (msg.includes('ENOENT')) {
          throw new RepoError(5, 'chromium is required to render the manual PDF.')
        }
        throw new RepoError(5, `PDF render failed: ${msg}`)
      }
    }
    return readFileSync(pdfPath)
  } finally {
    try {
      await close?.()
    } catch {
      /* bind already gone */
    }
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function renderIssuedPdf(
  book: IssuedBook,
  opts: { kind: PdfKind; downloadedAt?: Date; figure?: FigureResolver },
  hooks?: LedgerPersist,
): Promise<RenderedPdf> {
  const surface = book.manual.pagination?.control_surface ?? 'rev-only'
  if (surface === 'lep' || surface === 'les') {
    return renderPagedPdf(book, opts, hooks)
  }
  const { html, watermark } = buildManualHtml(book, opts)
  let bytes = await htmlToPdf(html)
  if (watermark) bytes = await overlayWatermark(bytes, watermark)
  return { bytes, filename: pdfFilename(book.manual, opts.kind), watermark }
}

async function renderPagedPdf(
  book: IssuedBook,
  opts: { kind: PdfKind; downloadedAt?: Date; figure?: FigureResolver },
  hooks?: LedgerPersist,
): Promise<RenderedPdf> {
  const bookRev = parseRevNumber(book.manual.current_issued)
  let current = book
  let ledger = current.ledger ?? seedLedger(current.manual, summariesFromBook(current))
  for (let pass = 0; pass < 2; pass += 1) {
    const { html } = buildManualHtml(current, { ...opts, paged: true })
    let bytes = await htmlToPdf(html)
    const assignment = await assignPagesToLeaves(bytes, current.files.map((file) => file.meta.id))
    const counts = new Map<string, number>()
    for (const leafId of assignment) counts.set(leafId, (counts.get(leafId) ?? 0) + 1)
    for (const file of current.files) {
      if (!counts.has(file.meta.id)) counts.set(file.meta.id, 1)
    }
    const previousLep = effectivePages(ledger)
      .filter((page) => page.leafId === lepLeafId(current))
      .length
    ledger = applyCounts(ledger, counts, bookRev)
    hooks?.persistLedger(ledger)
    const nextLep = effectivePages(ledger)
      .filter((page) => page.leafId === lepLeafId(current))
      .length
    if (pass === 0 && nextLep !== previousLep && hooks?.rehydrate) {
      current = { ...hooks.rehydrate(), ledger }
      continue
    }
    const labels = footerLabels(current, ledger, assignment)
    bytes = await stampSlotFooters(bytes, labels)
    const stamp = opts.kind === 'reference' ? referenceWatermark(opts.downloadedAt ?? new Date()) : null
    if (stamp) bytes = await overlayWatermark(bytes, stamp)
    return { bytes, filename: pdfFilename(current.manual, opts.kind), watermark: stamp }
  }
  throw new RepoError(5, 'Page ledger render did not produce a PDF.')
}

function lepLeafId(book: IssuedBook): string | null {
  return book.files.find((file) => file.meta.managed === 'lep')?.meta.id ?? null
}

function footerLabels(book: IssuedBook, ledger: BookLedger, assignment: string[]): string[] {
  if (ledger.control_surface === 'lep') {
    // The n-th printed page of a leaf takes that leaf's n-th slot; an unpaginated leaf has none.
    const used = new Map<string, number>()
    return assignment.map((leafId) => {
      const n = used.get(leafId) ?? 0
      used.set(leafId, n + 1)
      const page = ledger.leaves.find((leaf) => leaf.id === leafId)?.pages.filter((item) => !item.omitted)[n]
      if (page) {
        const mark = page.dagger ? ' †' : ''
        return `${page.slot}${mark} · ${formatPageRev(page.rev_page)} · ${book.manual.abbrev}`
      }
      const file = book.files.find((item) => item.meta.id === leafId)
      return `${file?.meta.rev_last_changed ?? ''} · ${book.manual.abbrev}`.trim()
    })
  }
  return assignment.map((leafId) => {
    const file = book.files.find((item) => item.meta.id === leafId)
    const title = file?.meta.title ?? leafId
    const rev = file?.meta.rev_last_changed ?? ''
    return `${title} · ${rev} · ${book.manual.abbrev}`
  })
}

function stampHtml(watermark: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
@page { size: letter; margin: 0.32in 0.55in 0.5in 0.55in; }
body { margin: 0; }
.banner {
  text-align: center;
  color: #5c241f;
  font-family: ui-monospace, "IBM Plex Mono", monospace;
  font-size: 8.5pt;
  letter-spacing: 0.02em;
  border-bottom: 0.6pt solid #8a8373;
  padding: 2pt 8pt 6pt;
}
</style>
</head>
<body><div class="banner">${escapeHtml(watermark)}</div></body>
</html>`
}

async function overlayWatermark(body: Buffer, watermark: string): Promise<Buffer> {
  const dir = mkdtempSync(path.join(tmpdir(), 'revdesk-wm-'))
  const bodyPath = path.join(dir, 'body.pdf')
  const stampPath = path.join(dir, 'stamp.pdf')
  const outPath = path.join(dir, 'out.pdf')
  writeFileSync(bodyPath, body)
  writeFileSync(stampPath, await htmlToPdf(stampHtml(watermark)))
  try {
    try {
      await execFileAsync(toolPath('qpdf'), ['--overlay', stampPath, '--repeat=1', '--', bodyPath, outPath], {
        timeout: 20_000,
        windowsHide: true,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (msg.includes('ENOENT')) throw new RepoError(5, 'qpdf is required to stamp the reference PDF.')
      throw new RepoError(5, `PDF watermark failed: ${msg}`)
    }
    return readFileSync(outPath)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function summariesFromBook(book: IssuedBook): SectionSummary[] {
  return book.files.map((file) => ({
    id: file.meta.id,
    title: file.meta.title,
    rev_last_changed: file.meta.rev_last_changed,
    path: file.path,
    filename: path.basename(file.path),
    open_change: null,
    managed: file.meta.managed ?? null,
    lep_start: file.meta.lep_start ?? null,
  }))
}

async function assignPagesToLeaves(bytes: Buffer, ids: string[]): Promise<string[]> {
  if (!ids.length) return []
  const dir = mkdtempSync(path.join(tmpdir(), 'revdesk-pages-'))
  const file = path.join(dir, 'book.pdf')
  writeFileSync(file, bytes)
  try {
    const total = await pdfPageCount(file)
    const escaped = ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
    const header = new RegExp(`(${escaped})\\s*·\\s*rev last changed`, 'i')
    let current = ids[0]
    const assignment: string[] = []
    for (let page = 1; page <= total; page += 1) {
      const text = await pdfPageText(file, page)
      const hit = text.match(header)
      if (hit?.[1] && ids.includes(hit[1])) current = hit[1]
      assignment.push(current)
    }
    return assignment
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function pdfPageCount(file: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(toolPath('qpdf'), ['--show-npages', file], { timeout: 15_000, windowsHide: true })
    const n = Number(String(stdout).trim())
    if (Number.isFinite(n) && n > 0) return n
  } catch {
    /* fall through */
  }
  const { stdout } = await execFileAsync(toolPath('pdfinfo'), [file], { timeout: 15_000, windowsHide: true })
  const n = Number(String(stdout).match(/^Pages:\s+(\d+)/m)?.[1] ?? '0')
  return n > 0 ? n : 1
}

async function pdfPageText(file: string, page: number): Promise<string> {
  const { stdout } = await execFileAsync(toolPath('pdftotext'), ['-f', String(page), '-l', String(page), file, '-'], {
    timeout: 15_000,
    encoding: 'utf8',
    windowsHide: true,
  })
  return String(stdout)
}

async function stampSlotFooters(body: Buffer, labels: string[]): Promise<Buffer> {
  if (!labels.length) return body
  const dir = mkdtempSync(path.join(tmpdir(), 'revdesk-slots-'))
  const bodyPath = path.join(dir, 'body.pdf')
  writeFileSync(bodyPath, body)
  try {
    const total = await pdfPageCount(bodyPath)
    const parts: string[] = []
    for (let page = 1; page <= total; page += 1) {
      const pagePath = path.join(dir, `p${page}.pdf`)
      const stamped = path.join(dir, `s${page}.pdf`)
      const stampPath = path.join(dir, `t${page}.pdf`)
      await execFileAsync(toolPath('qpdf'), [bodyPath, '--pages', '.', `${page}`, '--', pagePath], { timeout: 15_000, windowsHide: true })
      const label = labels[page - 1] ?? labels.at(-1) ?? ''
      writeFileSync(stampPath, await htmlToPdf(footerStampHtml(label)))
      await execFileAsync(toolPath('qpdf'), ['--overlay', stampPath, '--repeat=1', '--', pagePath, stamped], {
        timeout: 15_000,
        windowsHide: true,
      })
      parts.push(stamped)
    }
    const outPath = path.join(dir, 'out.pdf')
    await execFileAsync(toolPath('qpdf'), ['--empty', '--pages', ...parts, '--', outPath], { timeout: 30_000, windowsHide: true })
    return readFileSync(outPath)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (msg.includes('ENOENT')) throw new RepoError(5, 'qpdf is required to stamp slot footers.')
    throw new RepoError(5, `PDF slot stamp failed: ${msg}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function footerStampHtml(label: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
@page { size: letter; margin: 0; }
body { margin: 0; }
.footer {
  position: absolute;
  left: 0.7in;
  right: 0.7in;
  bottom: 0.36in;
  font-family: ui-monospace, "IBM Plex Mono", monospace;
  font-size: 8.5pt;
  color: #5c241f;
  letter-spacing: 0.02em;
  border-top: 0.6pt solid #8a8373;
  padding-top: 4pt;
}
</style>
</head>
<body><div class="footer">${escapeHtml(label)}</div></body>
</html>`
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderNode(node: JSONContent, figure?: FigureResolver): string {
  switch (node.type) {
    case 'doc':
      return `<div class="ProseMirror">${renderNodes(node.content, figure)}</div>`
    case 'heading': {
      const level = Math.min(Math.max(Number(node.attrs?.level ?? 1), 1), 5)
      return `<h${level}>${renderInline(node.content)}</h${level}>`
    }
    case 'paragraph':
      return `<p>${renderInline(node.content)}</p>`
    case 'orderedList':
      return `<ol>${renderNodes(node.content, figure)}</ol>`
    case 'bulletList':
      return `<ul>${renderNodes(node.content, figure)}</ul>`
    case 'listItem':
      return `<li>${renderNodes(node.content, figure)}</li>`
    case 'note':
    case 'caution':
    case 'warning':
      return `<aside class="callout callout-${node.type}" data-callout="${node.type}">${renderNodes(node.content, figure)}</aside>`
    case 'table':
      return `<table>${renderNodes(node.content, figure)}</table>`
    case 'tableRow':
      return `<tr>${renderNodes(node.content, figure)}</tr>`
    case 'tableHeader':
      return `<th>${renderNodes(node.content, figure)}</th>`
    case 'tableCell':
      return `<td>${renderNodes(node.content, figure)}</td>`
    case 'mermaid': {
      const source = String(node.attrs?.source ?? '')
      return `<figure class="mermaid-figure"><pre class="mermaid">${escapeHtml(source)}</pre></figure>`
    }
    case 'figure':
      return renderFigure(node, figure)
    case 'text':
      return renderText(node)
    default:
      return renderNodes(node.content, figure)
  }
}

function renderFigure(node: JSONContent, resolve?: FigureResolver): string {
  const src = String(node.attrs?.src ?? '')
  const caption = String(node.attrs?.caption ?? '')
  const width = /^(25|50|75|100)%$/.test(String(node.attrs?.width)) ? String(node.attrs?.width) : '100%'
  const found = resolve?.(src) ?? null
  const text = caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''
  if (!found) {
    const file = src.split('/').pop() ?? src
    return `<figure class="figure" style="width:${width}"><div class="figure-missing">Figure missing: ${escapeHtml(file)}</div>${text}</figure>`
  }
  return `<figure class="figure" style="width:${width}"><img src="data:${found.mime};base64,${found.bytes.toString('base64')}" alt="">${text}</figure>`
}

function renderNodes(nodes: JSONContent[] | undefined, figure?: FigureResolver): string {
  return (nodes ?? []).map((node) => renderNode(node, figure)).join('')
}

function renderInline(nodes: JSONContent[] | undefined): string {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === 'text') return renderText(node)
      if (node.type === 'hardBreak') return '<br>'
      return renderInline(node.content)
    })
    .join('')
}

function renderText(node: JSONContent): string {
  let html = escapeHtml(node.text ?? '')
  for (const mark of node.marks ?? []) {
    if (mark.type === 'bold') html = `<strong>${html}</strong>`
    else if (mark.type === 'italic') html = `<em>${html}</em>`
    else if (mark.type === 'underline') html = `<u>${html}</u>`
  }
  return html
}
