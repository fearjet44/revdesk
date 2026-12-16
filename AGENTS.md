# AGENTS.md — Revdesk rules for coding agents

This is the one repo rulebook (`CLAUDE.md` imports it; global rules in `~/.agents/AGENTS.md` apply alongside it). Lock docs under `docs/plan/*.md` add architectural contracts. If a lock contradicts this file, stop and ask; do not pick.

## 1. What Revdesk is

An editor and change-control desk for the people who write and control an operator's manuals (GOM, training program, and so on). The React desk lives in `src/`, backed by the Node server (`server/`) and CLI (`cli/revdesk.ts`) which share the same verbs and library engine.

The **library** is a folder: Markdown leaves with YAML frontmatter plus control YAML (`manuals/`, `control/`, `artifacts/`, `.revdesk/`). When it is a git working tree, Revdesk commits and tags it, and a bound GitHub/GitLab origin is the optional shared layer. Revdesk also runs as an isolated single-tenant managed workspace (**Ready 4 Manuals**, `r4manuals.com`, `REVDESK_HOSTED=1`) on a persistent volume. **Solo file-backed no-auth mode is not a prototype. It stays.**

## 2. Read order

1. This file and global rules (`~/.agents/AGENTS.md`).
2. The relevant GitHub Issue and Milestone on [`fearjet44/revdesk`](https://github.com/fearjet44/revdesk/issues).
3. Relevant architectural lock docs in [`docs/plan/`](docs/plan/). Do not weaken a lock; if one is in your way, stop and ask.

## 3. Invariants (never weaken)

- **The desk never says Git.** No "branch", "commit", "tag", "push", "merge", or "repo" in UI text. The reviewer screen may show a line diff. Use the words the runbooks use (library, launch, issued, bind).
- **Never `git push --force`. Never delete or move an `issued/` tag.** A hand-moved tag must show `tag_ok: false`. Do not "fix" that.
- **A full revision exists only after `issue` with a stored, hashed instrument** (letter + sha256). Operating sooner is a TR against the last launched revision. Revision numbers are assigned at full launch only.
- **Publish ≠ issued.** Nothing pushes a book to crews unless Revdesk would allow a TR or a launched revision.
- **Company manuals never enter this repo.** Real operator text, figures, and PDFs go to a private library (a folder or a private repo the operator binds), never to `data/`, `fixtures/`, `corpus/` commits, test snapshots, or PR descriptions. `corpus/` is gitignored for local parser training only. The in-repo `data/` library is the public **practice** sample (placeholder text). One approved exception: `fixtures/ingest/samples/foobar-gom-practice.docx`, a cut-down, sanitized excerpt for the fictional Foo Bar Air, approved by the operator on 2026-10-11. Add no other derived text without the operator's approval.
- **No smoke dirt in commits.** Do not commit CHGs, crew findings, working copies, or ledgers that you created while poking the desk.
- **LEP and managed leaves follow their locks**: `lep-page-ledger.md`, `managed-leaves.md`, `issued-pdf.md`, `mermaid.md`, `figures.md`. ROR, LEP, LES, and TOC are managed, not author pages. `rev-only` books do not get an invented LEP.
- **Blank forms are leaves. Filled, signed forms are records.** Do not mix them.
- **Exit codes are the contract**: `0` ok · `2` validation · `3` not found · `4` not allowed · `5` pipeline/tool. Throw `RepoError(code, message)`.

## 4. Workflow & code areas

Follow the global solo-dev workflow (`~/.agents/AGENTS.md`) for `fearjet44/revdesk`:

- **Issues for tracking, branches for work, direct squash-merge to `main`:** Track backlog work in GitHub Issues/Milestones (`fearjet44`). Develop on a short-lived feature/issue branch rather than committing directly to `main`.
- **Optional worktrees:** Gitignored `.worktrees/<name>` directories remain useful when running parallel tasks or previewing a branch on the Linux box with `./bin/revdesk desk deploy`.
- **Direct squash-merge to `main`:** Once implementation is complete and all relevant local checks pass, update `main`, `git merge --squash <branch>` with a rich decision-log commit message (`Closes #<id>` / `Refs #<id>`), push `main`, and delete the feature branch without opening a solo PR. Never land on `main` if any check fails.
- Keep commits scoped to the task and avoid folding in unrelated smoke edits.

### Repo orientation

- **Platform & tooling:** `server/tools.ts`, `server/config.ts`, `server/standalone.ts`, `quickshell/**`, `scripts/desk-deploy*`, `scripts/revdesk-qs.sh`, `bin/`, `src/components/DoctorView.tsx`
- **Ingest:** `server/ingest.ts`, `server/ingest/**`, `fixtures/ingest/`, `src/components/IngestDialog.tsx`, `scripts/slice6*`, `scripts/slice7*`, `scripts/ingest-*`
- **Editor, print & figures:** `src/schema/**`, `src/components/**`, `server/print.ts`, `server/theme.ts`, `server/mermaid.ts`, `server/figures.ts`
- **Control & git:** `server/repo.ts`, `server/git.ts`, `server/ledger.ts`, `server/managed.ts`, `server/diff.ts`, `server/marks.ts`, `data/` (sample library)
- **Shared entry points:** `server/plugin.ts`, `cli/revdesk.ts`, `src/App.tsx`, `src/api.ts`, `server/types.ts`, `src/types.ts`

## 5. Build and test

```sh
npm ci
npx tsc -b              # types
npm run lint            # oxlint
npm run test:md         # schema round-trip, steps, theme, pdf, findings, instrument, compose, managed, ledger, mermaid, tools, bullets, figures
npm run test:slice6     # ingest classify + practice scaffold
npm run test:slice7     # bind + ingest from file
npm run test:ingest-docx # .docx ingest + completeness gate + LEP copy
npm run test:slice2 / test:slice3 / test:slice9 / test:slice10 / test:review
npm run test:desk       # desk deploy drop-in / worktree tests
npm run test:qs         # standalone --api-only + Quickshell QML checks
npm run build && npm run build:server   # dist/ + dist-server/server.mjs
```

Every change runs `npx tsc -b`, `npm run lint`, and `npm run test:md`. Add area checks as needed:

| Area | Also run |
|---|---|
| Platform / tooling | `npm run build && npm run build:server`; `npm run test:desk` if `scripts/desk-deploy*` changed |
| Ingest | `npm run test:slice6`, `npm run test:slice7`, `npm run test:ingest-docx`, and `npm run build:server` if dependencies changed |
| Editor & figures | `npm run test:slice10` if print/pagination changed; `npm run test:review` if review UI changed |
| Control & git | `npm run test:slice2`, `test:slice3`, `test:slice9`, `test:slice10`, `test:review` |

The `scripts/*.sh` acceptance scripts are bash (macOS and Linux). PDF tests need Chrome or Chromium (Edge on Windows), qpdf, and poppler. Tests that need the gitignored `corpus/` skip when it is empty; keep it that way.

Tests run against temp directories (`mkdtemp`) or `fixtures/`. Never point a test at the operator's library.

## 6. Running the desk, per machine

- **macOS (primary dev machine):** `npm run dev` (Vite on `127.0.0.1:5173`) or `node --experimental-strip-types server/standalone.ts`. Prerequisites: `brew install node git qpdf poppler` plus Google Chrome.
- **The Linux box (`~/Work/revdesk`) only:** the desk there is the systemd **user** unit `revdesk.service` running `npm run dev`. On that box, do **not** also run `npm run dev` (it fights the unit for `:5173`); Ready for Duty owns `:5175`. Test a branch or worktree with `./bin/revdesk desk deploy --branch <name>` (or `--tree` / `--pr N`), and return with `./bin/revdesk desk origin`. `~/Work/revdesk` is fast-forward only from origin, not a merge target. Restart the unit after a `server/plugin.ts`-family change (`systemctl --user restart revdesk`); HMR does not reload the API. Tailscale Serve, the `public-demo` Funnel on `:8443`, and the port rules are in `docs/runbook/server.md`. All of this is dev tooling, not the product.

## 7. Code conventions

- TypeScript run directly by Node (`node --experimental-strip-types`). Import with the `.ts` suffix. No build step for server or CLI code in dev.
- Match the surrounding style: small functions, early returns, no classes where a function will do, few comments, and a comment only when it explains *why*. Prose in docs and UI copy is short and plain.
- **External binaries** (Chrome/Edge, `qpdf`, `pdftotext`, `pdfinfo`, `pdffonts`, `git`) are resolved through `server/tools.ts`. Do not hard-code a path or call a bare binary name elsewhere.
- **Library text** is read through the CRLF-normalizing reader (`readLibraryText` in `server/tools.ts`), so Windows checkouts parse.
- Section Markdown is produced by building `JSONContent` and calling `serializeBody()` (`src/schema/markdown.ts`). Never concatenate Markdown strings for leaf bodies, so the editor can always parse what was written.
- **No new npm dependency** without a clear need. Prefer pure-JS packages that bundle into `dist-server/server.mjs`.
- Keep paths portable: `path.join`, never `'/'` string joins for filesystem paths. The library's own relative paths (`manuals/<id>/…`) stay forward-slash.
- UI copy follows §3: no Git words.

## 8. Crew findings (`control/findings/`)

YAML notes a crew leaves on an **issued** leaf: one file per finding, `control/findings/<issue-id>/cf-….yaml`. They are not written into `manuals/<id>/sections/*.md` and never ride `issued/` at launch (lock: `docs/plan/issued-pdf.md`). The path is deliberately **not** gitignored: findings are control records like `control/changes/`, and `control/` is an allowed snapshot prefix. Do not add it to `.gitignore`. Do not commit smoke findings. Solo mode has one identity (Chief Pilot). Answers (Done/Stand/Later) are tracked in [#45](https://github.com/fearjet44/revdesk/issues/45).

## 9. When you are stuck

Say so plainly in chat: what you tried, what failed, the exact error. Do not widen scope to get unstuck. Do not weaken a test to make it pass. Do not invent a lock.
