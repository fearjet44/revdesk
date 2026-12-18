#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  applyIngest,
  classifySource,
  formatClassification,
  listCatalogs,
  loadCatalog,
  scaffoldCatalog,
  type IngestApplyResult,
} from '../server/ingest.ts'
import { formatReportSummary } from '../server/ingest/report.ts'
import { hostedAuthStatus, resendWelcomeEmail, resetAdminMfa } from '../server/auth.ts'
import {
  assertNotRootForWrite,
  stageHostedManual,
  verifyHostedWorkspace,
  type HostedVerifyReport,
  type StageHostedResult,
} from '../server/hosted.ts'
import { bindRemote, libraryInfo, resolveLibraryRoot } from '../server/config.ts'
import { figureResolver } from '../server/figures.ts'
import { formatPageRev, type BookLedger } from '../server/ledger.ts'
import { doctor, type DoctorReport } from '../server/tools.ts'
import { renderIssuedPdf } from '../server/print.ts'
import { parseDeskArgs, runDesk } from '../scripts/desk-deploy.mjs'
import { Repo, RepoError } from '../server/repo.ts'
import type {
  ChangeRecord,
  InstrumentRecord,
  IssueRecord,
  LaunchedStatus,
  ReviewComment,
  SectionReview,
  TouchAction,
  TrRecord,
} from '../server/types.ts'

const ROOT = path.resolve(
  process.env.REVDESK_APP_ROOT?.trim() || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'),
)
let resolvedData: string | null = null

// Resolved on first use: with a bound library this can clone, and doctor must answer before that.
function dataRoot(): string {
  resolvedData ??= resolveLibraryRoot(ROOT)
  return resolvedData
}

async function main(argv: string[]): Promise<number> {
  const args = [...argv]
  const json = takeFlag(args, '--json')

  if (args.length === 0 || args[0] === 'help' || args[0] === '--help' || args[0] === '-h') {
    printHelp()
    return 0
  }

  const [cmd, sub, ...rest] = args

  if (cmd === 'desk') {
    const out = await runDesk(parseDeskArgs(sub, rest))
    console.log(JSON.stringify(out.json, null, 2))
    return out.exitCode
  }

  if (cmd === 'config') {
    return runConfig(json, sub, rest)
  }

  if (cmd === 'doctor') {
    const report = doctor()
    emit(json, report, formatDoctor)
    return report.ok ? 0 : 5
  }

  if (cmd === 'hosted') {
    return runHosted(json, sub, rest)
  }

  const repo = new Repo(dataRoot())

  try {
    if (cmd === 'status') {
      return emit(json, cmdStatus(repo), formatStatus)
    }

    if (cmd === 'launched') {
      const id = requirePositional(sub ? [sub, ...rest] : rest, 0, 'manual id')
      return emit(json, repo.launched(id), formatLaunched)
    }

    if (cmd === 'ledger' && sub === 'refresh') {
      const id = requirePositional(rest, 0, 'manual id')
      await renderIssuedPdf(repo.issuedBook(id), { kind: 'regulator', figure: figureResolver(repo.root, id) }, {
        persistLedger: (ledger) => repo.writeLedger(id, ledger),
        rehydrate: () => repo.issuedBook(id),
      })
      return emit(json, repo.readLedger(id), formatLedger)
    }

    if (cmd === 'ledger' && sub === 'show') {
      const id = requirePositional(rest, 0, 'manual id')
      return emit(json, repo.readLedger(id), formatLedger)
    }

    if (cmd === 'ledger') {
      const id = requirePositional(sub ? [sub, ...rest] : rest, 0, 'manual id')
      return emit(json, repo.readLedger(id), formatLedger)
    }

    if (cmd === 'ingest' && sub === 'classify') {
      const file = requirePositional(rest, 0, 'docx, pdf, or text file')
      return emit(json, await classifySource(path.resolve(file)), formatClassification)
    }

    if (cmd === 'ingest' && sub === 'scaffold') {
      const opts = parseOpts(rest)
      const catalogId = opts.catalog ?? requirePositional(rest, 0, 'catalog id')
      const out = opts.out ? path.resolve(opts.out) : dataRoot()
      assertNotRootForWrite(out, 'ingest scaffold')
      const result = scaffoldCatalog(catalogId, out)
      return emit(json, result, (row) =>
        [`${row.id}  ${row.sections} sections`, `root ${row.root}`, ...row.files.map((f) => `  ${f}`)].join(
          '\n',
        ),
      )
    }

    if (cmd === 'ingest' && sub === 'catalogs') {
      const rows = listCatalogs().map((id) => loadCatalog(id))
      return emit(json, rows, (list) =>
        table(
          ['ID', 'ABBREV', 'SURFACE', 'STYLE', 'LEAVES', 'TITLE'],
          list.map((c) => [
            c.id,
            c.abbrev,
            c.pagination.control_surface,
            c.house_style,
            String(c.leaves.length),
            c.title,
          ]),
        ),
      )
    }

    if (cmd === 'ingest') {
      const all = sub ? [sub, ...rest] : rest
      const tokens = all.filter((token) => token !== '--practice' && token !== '--replace' && token !== '--accept-gaps')
      const opts = parseOpts(tokens)
      const file = ingestFileArg(tokens[0], tokens.slice(1), opts)
      const out = opts.out ? path.resolve(opts.out) : dataRoot()
      assertNotRootForWrite(out, 'ingest')
      const result = await applyIngest(
        {
          file,
          bodies: all.includes('--practice') ? 'practice' : 'source',
          replace: all.includes('--replace'),
          accept_gaps: all.includes('--accept-gaps'),
        },
        out,
      )
      return emit(json, result, formatIngestApply)
    }

    if (cmd === 'git' && sub === 'status') {
      return emit(json, repo.gitStatus(), formatGitStatus)
    }

    if (cmd === 'git') {
      throw new RepoError(
        2,
        'The only git command is `revdesk git status`. Tags are cut by `issue` / `tr issue` only; use `revdesk sync` to sync with a bound origin.',
      )
    }

    if (cmd === 'sync') {
      const result = repo.syncLibrary()
      emit(json, result, formatSync)
      return result.ok ? 0 : 2
    }

    if (cmd === 'manual' && sub === 'list') {
      return emit(json, repo.listManuals(), (rows) =>
        table(
          ['ID', 'ABBREV', 'CURRENT', 'NEXT', 'CLASS', 'TITLE'],
          rows.map((m) => [
            m.id,
            m.abbrev,
            m.current_issued ?? '—',
            String(m.next_revision),
            m.control_class,
            m.title,
          ]),
        ),
      )
    }

    if (cmd === 'manual' && sub === 'show') {
      const id = requirePositional(rest, 0, 'manual id')
      return emit(json, repo.getManual(id), formatManual)
    }

    if (cmd === 'change' && sub === 'list') {
      return emit(json, repo.listChanges(), (rows) =>
        table(
          ['ID', 'KIND', 'STATUS', 'MANUAL', 'LAUNCH', 'TOUCHED', 'TITLE'],
          rows.map((c) => [
            c.id,
            c.kind === 'tr' ? 'TR' : c.kind === 'rev' ? 'REV' : 'WIP',
            c.status,
            c.manual,
            c.launch_id ?? '—',
            String(c.touched.length),
            c.title,
          ]),
        ),
      )
    }

    if (cmd === 'change' && sub === 'start') {
      const opts = parseOpts(rest)
      const change = repo.startChange({
        manual: requireOpt(opts, 'manual'),
        title: opts.title ?? (opts.supersedes ? `Supersede ${opts.supersedes}` : ''),
        reasonType: opts['reason-type'],
        reasonRef: opts.ref,
        reason: opts.reason,
        kind: opts.kind,
        sectionIds: collectOpt(rest, 'section'),
        supersedes: opts.supersedes,
      })
      return emit(json, change, formatChange)
    }

    if (cmd === 'change' && sub === 'show') {
      const id = requirePositional(rest, 0, 'change id')
      return emit(json, repo.readChange(id), formatChange)
    }

    if (cmd === 'change' && sub === 'touch') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      const change = repo.touchChange(
        id,
        requireOpt(opts, 'section'),
        (opts.action as TouchAction) || 'amend',
      )
      return emit(json, change, formatChange)
    }

    if (cmd === 'change' && sub === 'submit') {
      const id = requirePositional(rest, 0, 'change id')
      return emit(json, repo.transition(id, 'submit'), formatChange)
    }

    if (cmd === 'change' && sub === 'approve') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      return emit(json, repo.transition(id, 'approve', { role: opts.role }), formatChange)
    }

    if (cmd === 'change' && sub === 'open-letter') {
      const id = requirePositional(rest, 0, 'change id')
      return emit(json, repo.transition(id, 'open-letter'), formatChange)
    }

    if (cmd === 'change' && sub === 'withdraw') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      return emit(json, repo.withdraw(id, requireOpt(opts, 'why')), formatChange)
    }

    if (cmd === 'change' && sub === 'return-to-edit') {
      const id = requirePositional(rest, 0, 'change id')
      return emit(json, repo.returnToEdit(id), formatChange)
    }

    if (cmd === 'change' && sub === 'diff') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      const change = repo.readChange(id)
      const sectionId = opts.section ?? change.touched[0]?.id
      if (!sectionId) throw new RepoError(2, `${id} has no touched sections.`)
      return emit(json, repo.reviewSection(id, sectionId), formatReviewDiff)
    }

    if (cmd === 'change' && sub === 'comments') {
      const id = requirePositional(rest, 0, 'change id')
      return emit(json, repo.listComments(id), formatComments)
    }

    if (cmd === 'change' && sub === 'comment') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      const comment = repo.addComment(id, {
        section: requireOpt(opts, 'section'),
        line: Number(opts.line),
        side: opts.side === 'old' ? 'old' : 'new',
        body: requireOpt(opts, 'body'),
      })
      return emit(json, comment, formatComment)
    }

    if (cmd === 'change' && sub === 'answer') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      const comment = repo.answerComment(id, {
        comment: requireOpt(opts, 'comment'),
        status: requireOpt(opts, 'status'),
        reason: opts.reason,
      })
      return emit(json, comment, formatComment)
    }

    if (cmd === 'instrument' && sub === 'attach') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      return emit(
        json,
        repo.attachInstrument(id, {
          file: requireOpt(opts, 'file'),
          type: requireOpt(opts, 'type'),
          authority: requireOpt(opts, 'authority'),
          dated: requireOpt(opts, 'dated'),
          reference: opts.reference,
        }),
        formatChange,
      )
    }

    if (cmd === 'instrument' && sub === 'show') {
      const id = requirePositional(rest, 0, 'change id')
      return emit(json, repo.showInstrument(id), formatInstrument)
    }

    if (cmd === 'compose') {
      const id = requirePositional(sub ? [sub, ...rest] : rest, 0, 'change id')
      const opts = parseOpts(sub ? rest : rest.slice(1))
      const as = opts.as === 'tr' || opts.as === 'rev' ? opts.as : undefined
      let body = opts.body ?? ''
      if (opts['body-file']) {
        const src = path.resolve(opts['body-file'])
        body = readFileSync(src, 'utf8')
      }
      return emit(
        json,
        repo.composeLetter(id, {
          to: requireOpt(opts, 'to'),
          from: requireOpt(opts, 'from'),
          dated: requireOpt(opts, 'dated'),
          subject: requireOpt(opts, 'subject'),
          authority: requireOpt(opts, 'authority'),
          body,
          as,
        }),
        formatChange,
      )
    }

    if (cmd === 'section' && sub === 'get') {
      const sectionId = requirePositional(rest, 0, 'section id')
      const opts = parseOpts(rest.slice(1))
      const changeId = requireOpt(opts, 'change')
      const file = repo.getSectionForChange(sectionId, changeId)
      if (opts.out) {
        writeFileSync(path.resolve(opts.out), file.markdown)
        if (json) console.log(JSON.stringify(file, null, 2))
        else console.log(`wrote ${opts.out}`)
        return 0
      }
      return emit(json, file, () => file.markdown.replace(/\n$/, ''))
    }

    if (cmd === 'section' && sub === 'put') {
      const sectionId = requirePositional(rest, 0, 'section id')
      const opts = parseOpts(rest.slice(1))
      const changeId = requireOpt(opts, 'change')
      const filePath = requireOpt(opts, 'file')
      const markdown = readFileSync(path.resolve(filePath), 'utf8')
      const file = repo.putSectionForChange(sectionId, changeId, markdown, {
        mark: opts.mark,
        note: opts.note,
      })
      return emit(json, file, () => `wrote ${file.path}`)
    }

    if (cmd === 'preview') {
      const id = requirePositional(sub ? [sub, ...rest] : rest, 0, 'change id')
      return emit(json, repo.preview(id), formatPreview)
    }

    if (cmd === 'issue' && sub === 'show') {
      const id = requirePositional(rest, 0, 'issue id')
      return emit(json, repo.readIssue(id), formatIssue)
    }

    if (cmd === 'issue') {
      const tokens = sub === undefined ? rest : [sub, ...rest]
      const id = requirePositional(tokens, 0, 'change id')
      const opts = parseOpts(tokens.slice(1))
      return emit(json, await repo.issueFull(id, requireOpt(opts, 'effective')), formatIssue)
    }

    if (cmd === 'tr' && sub === 'issue') {
      const id = requirePositional(rest, 0, 'change id')
      const opts = parseOpts(rest.slice(1))
      return emit(
        json,
        repo.issueTr(id, {
          parent: requireOpt(opts, 'parent'),
          authority: requireOpt(opts, 'authority'),
          file: opts.file,
          expires: opts.expires,
        }),
        formatTr,
      )
    }

    if (cmd === 'tr' && sub === 'list') {
      const opts = parseOpts(rest)
      return emit(json, repo.listTrs({ manual: opts.manual }), (rows) =>
        table(
          ['ID', 'STATE', 'PARENT', 'CHANGE', 'AUTHORITY', 'EXPIRES'],
          rows.map((t) => [
            t.id,
            t.state,
            t.parent,
            t.change,
            t.authority,
            t.expires ?? '—',
          ]),
        ),
      )
    }

    if (cmd === 'tr' && sub === 'show') {
      const id = requirePositional(rest, 0, 'tr id')
      return emit(json, repo.readTr(id), formatTr)
    }

    throw new RepoError(2, `Unknown command: ${args.join(' ')}\nRun \`revdesk help\` for usage.`)
  } catch (error) {
    return fail(error, json)
  }
}

function fail(error: unknown, json: boolean): number {
  if (error instanceof RepoError) {
    if (json) console.log(JSON.stringify({ error: error.message, code: error.status }))
    else console.error(`error: ${error.message}`)
    return mapExit(error.status)
  }
  const message = error instanceof Error ? error.message : String(error)
  if (json) console.log(JSON.stringify({ error: message }))
  else console.error(`error: ${message}`)
  return 1
}

function mapExit(status: number): number {
  if (status === 2 || status === 3 || status === 4 || status === 5) return status
  if (status === 404) return 3
  if (status === 403) return 4
  if (status === 400 || status === 409) return 2
  return 1
}

function cmdStatus(repo: Repo) {
  const desk = repo.desk()
  return {
    root: dataRoot(),
    manuals: desk.manuals.map((m) => ({
      id: m.id,
      abbrev: m.abbrev,
      current_issued: m.current_issued,
      next_revision: m.next_revision,
      control_class: m.control_class,
      effective: m.effective,
    })),
    open_changes: desk.changes.filter((c) => c.status !== 'launched' && c.status !== 'withdrawn'),
    issues: desk.issues.slice(0, 5),
    active_trs: desk.trs.filter((t) => t.state === 'launched').slice(0, 10),
  }
}

function formatStatus(data: ReturnType<typeof cmdStatus>): string {
  const lines: string[] = [`revdesk · ${data.root}`, '', 'MANUALS']
  for (const m of data.manuals) {
    lines.push(
      `  ${m.abbrev}  ${m.current_issued ?? '(never launched)'}  next ${m.next_revision}  ${m.control_class}`,
    )
  }
  lines.push('', 'OPEN CHANGES')
  if (!data.open_changes.length) lines.push('  (none)')
  for (const c of data.open_changes) {
    lines.push(`  ${c.id}  ${c.status.padEnd(16)}  ${c.title}`)
  }
  lines.push('', 'ACTIVE TRs')
  if (!data.active_trs.length) lines.push('  (none)')
  for (const t of data.active_trs) {
    lines.push(`  ${t.id}  ${t.parent}  ${t.summary}`)
  }
  lines.push('', 'RECENT FULL ISSUES')
  if (!data.issues.length) lines.push('  (none)')
  for (const i of data.issues) {
    lines.push(`  ${i.id}  eff ${i.effective}  ${i.summary}`)
  }
  return lines.join('\n')
}

function formatLaunched(data: LaunchedStatus): string {
  const lines = [
    `full:       ${data.full ? `${data.full}  launched` : '(none — never launched)'}`,
    `active TRs: ${data.active_trs.length ? data.active_trs.join(', ') : '(none)'}`,
    `next full:  ${data.next_full} (not launched)`,
  ]
  return lines.join('\n')
}

function formatManual(manual: ReturnType<Repo['getManual']>): string {
  const lines = [
    `${manual.abbrev}  ${manual.title}`,
    `id ${manual.id}  ${manual.control_class}  owner ${manual.owner}  authority ${manual.authority}`,
    `current ${manual.current_issued ?? '(none)'}  next_revision ${manual.next_revision}  effective ${manual.effective ?? '—'}`,
    '',
    'SECTIONS',
  ]
  for (const s of manual.sections) {
    const lock = s.open_change ? `  on ${s.open_change}` : ''
    lines.push(`  ${s.id.padEnd(16)}  ${s.rev_last_changed.padEnd(6)}  ${s.title}${lock}`)
  }
  return lines.join('\n')
}

function formatChange(change: ChangeRecord): string {
  const lines = [
    `${change.id}  ${change.status}  ${change.kind === 'tr' ? 'TR' : change.kind === 'rev' ? 'REV' : 'WIP'}`,
    change.title,
    `manual ${change.manual}  author ${change.author}  created ${change.created}`,
    `reason ${change.reason}`,
  ]
  if (change.reason_meta) {
    lines.push(
      `reason-type ${change.reason_meta.type}${change.reason_meta.ref ? `  ref ${change.reason_meta.ref}` : ''}`,
    )
  }
  if (change.supersedes) lines.push(`supersedes ${change.supersedes}`)
  if (change.launch_id) lines.push(`launch ${change.launch_kind} ${change.launch_id}`)
  if (change.instrument) {
    lines.push(
      `instrument ${change.instrument.type}  ${change.instrument.authority}  ${change.instrument.file}`,
    )
    lines.push(`  sha256 ${change.instrument.sha256}`)
  } else {
    lines.push('instrument (none)')
  }
  if (change.correspondence) {
    const letter = change.correspondence
    lines.push(
      `correspondence ${letter.kind}  ${letter.authority}  ${letter.file}${
        letter.kind === 'request' ? '  (not the launch instrument)' : ''
      }`,
    )
    lines.push(`  ${letter.subject}`)
    lines.push(`  sha256 ${letter.sha256}`)
  }
  lines.push('', 'TOUCHED')
  if (!change.touched.length) lines.push('  (none)')
  for (const t of change.touched) {
    lines.push(`  ${t.id}  ${t.action}  ${t.title}`)
    lines.push(`    working ${t.working}`)
    if (t.mark) lines.push(`    mark ${t.mark}${t.mark_note ? `  ${t.mark_note}` : ''}`)
  }
  lines.push('', 'HISTORY')
  for (const h of change.history) {
    lines.push(`  ${h.at}  ${h.action}${h.note ? ` — ${h.note}` : ''}`)
  }
  return lines.join('\n')
}

function formatInstrument(inst: InstrumentRecord): string {
  return [
    `${inst.type}  authority ${inst.authority}`,
    `file ${inst.file}`,
    `sha256 ${inst.sha256}`,
    `dated ${inst.dated}${inst.reference ? `  ref ${inst.reference}` : ''}`,
  ].join('\n')
}

function formatReviewDiff(review: SectionReview): string {
  const lines = [
    `DIFF ${review.change.id}  ${review.section.id}  ${review.section.title}`,
    `notes ${review.notes_ref}${review.commit ? `  commit ${review.commit}` : ''}${review.branch ? `  branch ${review.branch}` : ''}`,
    '',
  ]
  for (const row of review.rows) {
    const oldN = row.old_line == null ? '    ' : String(row.old_line).padStart(4)
    const newN = row.new_line == null ? '    ' : String(row.new_line).padStart(4)
    const mark = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '
    lines.push(`${oldN} ${newN} ${mark} ${row.text}`)
  }
  if (review.comments.length) {
    lines.push('', 'COMMENTS')
    for (const comment of review.comments) lines.push(formatComment(comment))
  }
  return lines.join('\n')
}

function formatComments(rows: ReviewComment[]): string {
  if (!rows.length) return 'No review comments.'
  return rows.map(formatComment).join('\n\n')
}

function formatComment(comment: ReviewComment): string {
  const lines = [
    `${comment.id}  ${comment.status}  ${comment.section}  ${comment.side}:${comment.line}`,
    `  ${comment.path}`,
    `  ${comment.from}  ${comment.author}  ${comment.at}`,
    `  ${comment.body}`,
  ]
  if (comment.suggest) lines.push(`  suggest ${comment.suggest}`)
  if (comment.cite) lines.push(`  cite ${comment.cite}`)
  if (comment.reason) lines.push(`  reason ${comment.reason}`)
  return lines.join('\n')
}

function formatPreview(preview: ReturnType<Repo['preview']>): string {
  const lines = [
    `PREVIEW ${preview.change.id}  (${preview.change.status})`,
    `${preview.manual.abbrev} current ${preview.manual.current_issued ?? '(none)'}  next full ${preview.manual.next_revision}`,
    preview.change.title,
    `reason ${preview.change.reason}`,
    '',
  ]
  if (!preview.sections.length) {
    lines.push('No sections touched.')
    return lines.join('\n')
  }
  for (const s of preview.sections) {
    const mark = s.unchanged ? 'unchanged from issued' : 'working differs from issued'
    lines.push(`${s.id}  ${s.action}  ${s.title}`)
    lines.push(`  source ${s.source} (${s.source_rev})`)
    lines.push(`  working ${s.working} (${s.working_rev})  ${mark}`)
  }
  return lines.join('\n')
}

function formatIssue(issue: IssueRecord): string {
  const lines = [
    `${issue.id}  ${issue.kind}  ${issue.state}`,
    issue.summary,
    `revision ${issue.revision}  ${issue.control_class}  effective ${issue.effective}`,
    `change ${issue.change}  supersedes ${issue.supersedes ?? '—'}`,
    `instrument ${issue.instrument.type}  ${issue.instrument.authority}  ${issue.instrument.file ?? 'not on file'}`,
    `  sha256 ${issue.instrument.sha256 ?? 'not on file'}`,
    `artifact ${issue.manual_artifact.file}  sha256 ${issue.manual_artifact.sha256}`,
    `git_tag ${issue.git_tag}  source_commit ${issue.source_commit ?? 'null'}${issue.git_skipped ? '  git_skipped' : ''}`,
    `launched_at ${issue.launched_at}`,
  ]
  if (issue.incorporated_trs.length) {
    lines.push(`incorporated_trs ${issue.incorporated_trs.join(', ')}`)
  }
  lines.push('', 'SECTIONS')
  for (const s of issue.sections) {
    lines.push(`  ${s.id.padEnd(16)}  ${s.rev_last_changed.padEnd(6)}  ${s.title}`)
  }
  return lines.join('\n')
}

function formatTr(tr: TrRecord): string {
  return [
    `${tr.id}  ${tr.kind}  ${tr.state}`,
    tr.summary,
    `parent ${tr.parent}  seq ${tr.seq}  change ${tr.change}`,
    `authority ${tr.authority}  expires ${tr.expires ?? '—'}`,
    `incorporated_by ${tr.incorporated_by ?? 'null'}`,
    `instrument ${tr.instrument.type}  ${tr.instrument.file}`,
    `  sha256 ${tr.instrument.sha256}`,
    `git_tag ${tr.git_tag || '(none)'}  source_commit ${tr.source_commit ?? 'null'}${tr.git_skipped ? '  git_skipped' : ''}`,
    `launched_at ${tr.launched_at}`,
  ].join('\n')
}

function formatGitStatus(data: ReturnType<Repo['gitStatus']>): string {
  const lines = [
    `enabled:        ${data.enabled}`,
    `root:           ${data.root ?? '(none)'}`,
    `data:           ${data.data_root}`,
    `config:         ${data.config_path ?? '(none)'}`,
    `remote:         ${data.remote ?? '(none)'}`,
    `push_on_launch: ${data.push_on_launch}`,
  ]
  if (data.remote) {
    lines.push(`ahead/behind:   ${data.ahead} / ${data.behind}`)
  }
  lines.push('', 'DIRTY')
  if (!data.dirty.length) lines.push('  (clean)')
  for (const p of data.dirty) lines.push(`  ${p}`)
  if (data.disallowed.length) {
    lines.push('', 'DISALLOWED')
    for (const p of data.disallowed) lines.push(`  ${p}`)
  }
  return lines.join('\n')
}

function formatSync(data: ReturnType<Repo['syncLibrary']>): string {
  if (data.skipped) return `sync skipped: ${data.reason ?? 'no origin'}`
  const lines = [
    `remote:  ${data.remote ?? '(none)'}`,
    `pulled:  ${data.pulled_commits} commit(s)  fetched tags: ${data.fetched_tags.length ? data.fetched_tags.join(', ') : '(none)'}`,
    `pushed:  ${data.pushed_commits} commit(s)  pushed tags:  ${data.pushed_tags.length ? data.pushed_tags.join(', ') : '(none)'}`,
  ]
  if (data.tag_mismatches.length) {
    lines.push('', 'TAG MISMATCHES (not moved)')
    for (const m of data.tag_mismatches) {
      lines.push(`  ${m.tag}  local ${m.local_commit.slice(0, 7)}  remote ${m.remote_commit.slice(0, 7)}`)
    }
  }
  return lines.join('\n')
}

function emit<T>(json: boolean, data: T, format: (data: T) => string): number {
  if (json) console.log(JSON.stringify(data, null, 2))
  else console.log(format(data))
  return 0
}

function formatDoctor(report: DoctorReport): string {
  return report.tools
    .map((tool) =>
      tool.path
        ? `ok       ${tool.name.padEnd(10)} ${tool.path}`
        : tool.override
          ? `missing  ${tool.name.padEnd(10)} ${tool.override.env} points at ${tool.override.path} (not found)`
          : `missing  ${tool.name.padEnd(10)} ${tool.install ?? 'no install line for this system'}`,
    )
    .join('\n')
}

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)))
  const fmt = (row: string[]) => row.map((cell, i) => (cell ?? '').padEnd(widths[i])).join('  ')
  return [fmt(headers), fmt(widths.map((w) => '-'.repeat(w))), ...rows.map(fmt)].join('\n')
}

function takeFlag(args: string[], flag: string): boolean {
  const i = args.indexOf(flag)
  if (i === -1) return false
  args.splice(i, 1)
  return true
}

function parseOpts(tokens: string[]): Record<string, string> {
  const opts: Record<string, string> = {}
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = tokens[i + 1]
    if (!next || next.startsWith('--')) {
      opts[key] = 'true'
      continue
    }
    opts[key] = next
    i += 1
  }
  return opts
}

function collectOpt(tokens: string[], key: string): string[] {
  const values: string[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] !== `--${key}`) continue
    const next = tokens[i + 1]
    if (!next || next.startsWith('--')) continue
    values.push(next)
    i += 1
  }
  return values
}

function requireOpt(opts: Record<string, string>, key: string): string {
  const value = opts[key]?.trim()
  if (!value) throw new RepoError(2, `Missing --${key}`)
  return value
}

function requirePositional(tokens: string[], index: number, label: string): string {
  const value = tokens[index]
  if (!value || value.startsWith('--')) throw new RepoError(2, `Missing ${label}`)
  return value
}

function runConfig(json: boolean, sub: string | undefined, rest: string[]): number {
  if (!sub || sub === 'show') {
    return emit(json, libraryInfo(ROOT), formatLibraryInfo)
  }
  if (sub === 'set') {
    const field = requirePositional(rest, 0, 'remote')
    if (field !== 'remote') {
      throw new RepoError(2, 'Usage: revdesk config set remote <url|"">')
    }
    const value = rest[1] ?? ''
    if (value.startsWith('--')) throw new RepoError(2, 'Usage: revdesk config set remote <url|"">')
    const info = bindRemote(value === '""' || value === "''" ? '' : value)
    if (!info.bound) {
      info.library_root = path.join(ROOT, 'data')
      info.solo = true
    }
    return emit(json, info, formatLibraryInfo)
  }
  throw new RepoError(2, 'Usage: revdesk config [show] | config set remote <url|"">')
}

function ingestFileArg(sub: string | undefined, rest: string[], opts: Record<string, string>): string {
  if (opts.file) return path.resolve(opts.file)
  if (sub === 'apply') return path.resolve(requirePositional(rest, 0, 'docx, pdf, or text file'))
  if (sub && !sub.startsWith('--')) return path.resolve(sub)
  throw new RepoError(
    2,
    'Usage: revdesk ingest <file> [--practice] [--replace] [--accept-gaps] | ingest apply <file> | ingest classify <file> | ingest scaffold --catalog <id> | ingest catalogs',
  )
}

function formatIngestApply(row: IngestApplyResult): string {
  const gold = row.matched_gold ? `known map ${row.catalog}` : 'from source map'
  const bodies = row.bodies === 'practice' ? 'practice copy' : 'source text'
  const snap = row.snapshot.skipped
    ? 'solo tree (not the bound library)'
    : row.snapshot.pushed
      ? 'wrote through to the bound library'
      : 'wrote on the local library'
  return [
    `${row.abbrev}  ${row.title}  ${row.sections} sections  ${gold}  ${bodies}`,
    `root ${row.root}`,
    snap,
    ...(row.report ? [formatReportSummary(row.report), `report control/ingest/${row.id}.yaml`] : []),
    ...row.files.map((file) => `  ${file}`),
  ].join('\n')
}

function formatLibraryInfo(info: ReturnType<typeof libraryInfo>): string {
  return [
    `remote:   ${info.remote || '(none — solo library)'}`,
    `bound:    ${info.bound}`,
    `solo:     ${info.solo}`,
    `library:  ${info.library_root || '(unbound)'}`,
    `config:   ${info.config_path}`,
    `cloned:   ${info.cloned}`,
  ].join('\n')
}

function formatLedger(ledger: BookLedger): string {
  const lines = [`${ledger.control_surface}  overflow ${ledger.overflow_style}`, '']
  for (const leaf of ledger.leaves) {
    const vis = leaf.pages.filter((page) => !page.omitted)
    lines.push(`${leaf.id}  ${leaf.scheme}  ${vis.length} face(s)  rev ${leaf.rev_content}`)
    for (const page of vis.slice(0, 6)) {
      lines.push(`  ${page.slot}  ${formatPageRev(page.rev_page)}${page.dagger ? ' †' : ''}`)
    }
    if (vis.length > 6) lines.push(`  … ${vis.length - 6} more`)
  }
  return lines.join('\n')
}

function printHelp(): void {
  console.log(`revdesk — controlled manual desk (file-backed)

Usage:
  revdesk status [--json]
  revdesk desk status | deploy --pr <n> | deploy --branch <name> | deploy --tree <path> | origin | public-demo on | off
  revdesk launched <manual-id>
  revdesk ledger show | refresh <manual-id>
  revdesk manual list | show <id>

  revdesk change list
  revdesk change start  --manual <id> --title "..." --section <id>
                        [--section <id> ...] [--kind tr|rev] [--reason "..."] [--reason-type <type>] [--ref <ref>]
                        [--supersedes GOM-Rn]
  revdesk change show | touch | submit | approve | open-letter | withdraw | return-to-edit
  revdesk change diff     <CHG> [--section <id>]
  revdesk change comments <CHG>
  revdesk change comment  <CHG> --section <id> --line N [--side new|old] --body "..."
  revdesk change answer   <CHG> --comment rc-… --status done|stand|later [--reason "..."]

  revdesk instrument attach <CHG> --file <path> --type <type> --authority <who> --dated YYYY-MM-DD
  revdesk instrument show   <CHG>
  revdesk compose <CHG> --to "..." --from "..." --dated YYYY-MM-DD --subject "..." --authority <who>
                        --body-file <path> | --body "..." [--as tr|rev]

  revdesk section get <id> --change <CHG> [--out file]
  revdesk section put <id> --change <CHG> --file <path> --mark RF|GS|SE|… [--note "…"]
  revdesk preview <CHG>

  revdesk issue <CHG> --effective YYYY-MM-DD
  revdesk issue show <GOM-Rn>

  revdesk tr issue <CHG> --parent <GOM-Rn> --authority <who> [--file <letter>] [--expires YYYY-MM-DD]
  revdesk tr list [--manual gom]
  revdesk tr show <GOM-Rn-TRk>

  revdesk git status
  revdesk sync [--json]

  revdesk doctor [--json]
  revdesk hosted status | verify [--uid N] [--gid N] | stage <file> [--replace] [--accept-gaps] [--allow-claimed] | reset-mfa | resend-welcome [--email <addr>] [--json]
  revdesk config [show]
  revdesk config set remote <url|"">

  revdesk ingest <docx|pdf|txt> [--practice] [--replace] [--accept-gaps] [--out dir]
  revdesk ingest apply <docx|pdf|txt> [--practice] [--replace] [--accept-gaps] [--out dir]
  revdesk ingest catalogs
  revdesk ingest classify <docx|pdf|txt> [--json]
  revdesk ingest scaffold --catalog gom-lep|tp [--out dir]

Exit: 0 ok · 2 validation · 3 not found · 4 not allowed · 5 pipeline
Data root: ${dataRoot()}  (override with REVDESK_DATA; empty config remote = data/)
`)
}

function parseIdFlag(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined
  if (!/^\d+$/.test(raw.trim())) throw new RepoError(2, `Invalid ${flag} value: ${raw} (expected integer).`)
  return Number.parseInt(raw.trim(), 10)
}

async function runHosted(json: boolean, sub: string | undefined, rest: string[]): Promise<number> {
  try {
    if (!sub || sub === 'status') {
      const status = hostedAuthStatus()
      return emit(json, status, formatHostedStatus)
    }
    if (sub === 'verify') {
      const opts = parseOpts(rest)
      const report = verifyHostedWorkspace({
        dataRoot: opts.data ? path.resolve(opts.data) : dataRoot(),
        expectedUid: parseIdFlag(opts.uid, '--uid'),
        expectedGid: parseIdFlag(opts.gid, '--gid'),
      })
      emit(json, report, formatHostedVerify)
      return report.ok ? 0 : 2
    }
    if (sub === 'stage') {
      const flags = new Set(['--replace', '--accept-gaps', '--allow-claimed'])
      const tokens = rest.filter((token) => !flags.has(token))
      const opts = parseOpts(tokens)
      const file = opts.file ? path.resolve(opts.file) : path.resolve(requirePositional(tokens, 0, 'manual file'))
      const result = await stageHostedManual({
        file,
        dataRoot: opts.data ? path.resolve(opts.data) : dataRoot(),
        replace: rest.includes('--replace'),
        acceptGaps: rest.includes('--accept-gaps'),
        allowClaimed: rest.includes('--allow-claimed'),
        expectedUid: parseIdFlag(opts.uid, '--uid'),
        expectedGid: parseIdFlag(opts.gid, '--gid'),
      })
      emit(json, result, formatHostedStage)
      return result.verify.ok ? 0 : 2
    }
    if (sub === 'reset-mfa') {
      assertNotRootForWrite(dataRoot(), 'hosted reset-mfa')
      try {
        const result = resetAdminMfa()
        return emit(json, result, (r) => `Reset MFA for ${r.email} (mfa_method: ${r.mfa_method})`)
      } catch (err) {
        if (err instanceof RepoError) throw err
        throw new RepoError(2, err instanceof Error ? err.message : 'Unable to reset MFA.')
      }
    }
    if (sub === 'resend-welcome') {
      assertNotRootForWrite(dataRoot(), 'hosted resend-welcome')
      const opts = parseOpts(rest)
      try {
        const result = await resendWelcomeEmail(opts.email)
        return emit(json, result, (r) => `Sent welcome claim email to ${r.recipient} (expires ${r.expiresAt})`)
      } catch (err) {
        if (err instanceof RepoError) throw err
        throw new RepoError(2, err instanceof Error ? err.message : 'Unable to resend welcome email.')
      }
    }
    throw new RepoError(2, `Unknown hosted subcommand: ${sub}`)
  } catch (err) {
    return fail(err, json)
  }
}

function formatHostedVerify(report: HostedVerifyReport): string {
  const lines = [
    `data_root: ${report.data_root}`,
    `auth_dir:  ${report.auth_dir}`,
    `owner:     expected ${report.expected_uid ?? '?'}:${report.expected_gid ?? '?'}  running ${report.running_uid ?? '?'}:${report.running_gid ?? '?'}`,
    `workspace: ${report.admin_claimed ? 'claimed' : 'unclaimed'}  manuals: ${report.manuals}`,
    '',
  ]
  for (const check of report.checks) {
    const tag = check.status.toUpperCase().padEnd(4)
    lines.push(`${tag}  ${check.name.padEnd(18)}  ${check.message}`)
    for (const detail of check.details ?? []) {
      lines.push(`      - ${detail}`)
    }
  }
  return lines.join('\n')
}

function formatHostedStage(result: StageHostedResult): string {
  const lines = [
    result.bootstrapped ? 'Bootstrapped empty hosted library.' : 'Using existing hosted library.',
    formatIngestApply(result.ingest),
    '',
    'VERIFY',
    formatHostedVerify(result.verify),
  ]
  return lines.join('\n')
}

function formatHostedStatus(status: ReturnType<typeof hostedAuthStatus>): string {
  const adminLine = status.admin
    ? `${status.admin.email}  mfa_method: ${status.admin.mfa_method}  recovery_remaining: ${status.admin.recovery_codes_remaining}`
    : '(unclaimed)'
  return [
    `hosted:           ${status.hosted}`,
    `plan:             ${status.plan}`,
    `brand:            ${status.brand}`,
    `mail_configured:  ${status.mail_configured}`,
    `claim_configured: ${status.claim_configured}`,
    `admin:            ${adminLine}`,
    `active_sessions:  ${status.active_sessions}`,
    `auth_path:        ${status.auth_path}`,
  ].join('\n')
}

const code = await main(process.argv.slice(2))
process.exit(code)
