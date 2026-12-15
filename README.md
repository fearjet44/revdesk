# REVDESK — Controlled Manual Desk

Local editor for controlled manuals. The author desk never mentions Git. The reviewer screen shows a line diff and stores comments as git notes. Persistence is Markdown with YAML frontmatter plus control YAML under `data/`. Procedure diagrams are mermaid fences, not pasted images.

## Run (UI)

On this box the desk is a systemd user unit (`revdesk.service`). Ready for Duty is `:5175`.

```sh
systemctl --user start revdesk
systemctl --user restart revdesk
./bin/revdesk desk status
./bin/revdesk desk deploy --pr 2
./bin/revdesk desk origin
./bin/revdesk desk public-demo on
./bin/revdesk desk public-demo off
```

`origin/main` is the source of truth. The primary checkout on the Linux box is fast-forward only, not a merge target. Test a branch with `revdesk desk deploy` (worktree + systemd drop-in). Details: [docs/runbook/server.md](docs/runbook/server.md).

From the repo root without systemd: `npm install && npm run dev`. Stop the unit first so the two do not fight over `:5173`.

Native Quickshell prototype on Omarchy (Wayland/Hyprland): `npm run qs` (details: [quickshell/README.md](quickshell/README.md)).

Standalone server & prerequisites (macOS, Linux, Windows): see [docs/runbook/server.md](docs/runbook/server.md).

## CLI

Same binary for Slice 1 + Slice 2. No server required. Override the library with `REVDESK_DATA`.

```sh
./bin/revdesk status
./bin/revdesk launched gom
npm run test:slice2   # Slice 2 acceptance path
npm run test:slice6   # Slice 6 ingest classify + practice scaffold
npm run test:slice7   # dummy remote bind + ingest from file (practice mode)
npm run test:slice9   # managed ROR / LOEP / LOES / TOC
npm run test:slice10  # page ledger paginate + LEP from YAML
npm run test:review   # reviewer diff + git-notes comments
```

### Launch model

- A **full revision** exists only after `issue` with a **stored instrument** (letter + sha256).
- Operating sooner → `tr issue` against the last launched full rev (`GOM-R13-TR1`).
- After full or TR launch, `change withdraw` exits 2.
- Revision numbers are assigned only at full launch (`manual.next_revision`).

```text
draft → review → approved → ready-to-launch → launched
                    ↘ approval-requested
                              ↘ edit
```

### Commands

```text
revdesk instrument attach <CHG> --file <path> --type <type> --authority <who> --dated YYYY-MM-DD
revdesk instrument show   <CHG>
revdesk compose <CHG> --to "..." --from "..." --dated YYYY-MM-DD --subject "..." --authority <who>
                      --body-file <path> | --body "..." [--as tr|rev]

revdesk issue <CHG> --effective YYYY-MM-DD
revdesk issue show <GOM-R14>

revdesk tr issue <CHG> --parent <GOM-R13> --authority <who> [--file <letter>] [--expires YYYY-MM-DD]
revdesk tr list [--manual gom]
revdesk tr show <GOM-R13-TR1>

revdesk launched <manual>
revdesk change withdraw <CHG>
revdesk change start --manual gom --supersedes GOM-R14 --reason-type regulator
revdesk change return-to-edit <CHG>
```

Exit codes: `0` ok · `2` validation · `3` not found · `4` not allowed · `5` pipeline.

## Layout

```
data/
  manuals/<id>/manual.yaml
  manuals/<id>/sections/*.md
  letters/…                    # sample POI letter + .eml for smoke attach
  control/changes/CHG-*.yaml
  control/working/CHG-*/…
  control/instruments/…        # hashed copies after attach; do not edit
  control/correspondence/…     # composed request (and TR memo before issue)
  control/issues/<MANUAL>-R<n>.yaml
  control/trs/<MANUAL>-R<n>-TR<k>.yaml
  artifacts/…                  # placeholder PDF this slice
```

Fixture for acceptance: `fixtures/tiny-gom`.

Sample section bodies in `data/` and `fixtures/` are **practice** text (lorem ipsum). Real company manuals go into a private library outside this repo (see [`corpus/README.md`](corpus/README.md)); never commit them. Parser-training PDFs go in `corpus/` (gitignored).

Nimbl-shaped samples `gom-lep` (LEP GOM) and `tp` (training program) keep the supplier’s section map; bodies are lorem. Record of Revisions, List of Effective Pages/Sections, and Table of Contents are automatically managed — not author pages. Classify a corpus PDF with `revdesk ingest classify <pdf>`. `.docx` source-text ingest (with completeness gate and LEP-to-ledger copy) is supported for private libraries via `revdesk ingest <file.docx>` or the Ingest dialog; add `--practice` (with a PDF or `.txt` export) to keep the section map with placeholder text. Real operator prose still never enters the in-repo sample library. Point the desk at the dummy library with `revdesk config set remote https://github.com/fearjet44/test-manual-repo.git` (`~/.config/revdesk/config.yaml`).

## Roadmap

Backlog, milestones, and platform direction (including the Quickshell prototype on Omarchy and a stem-to-stern Rust port) are tracked in [GitHub Milestones](https://github.com/fearjet44/revdesk/milestones) and [GitHub Issues](https://github.com/fearjet44/revdesk/issues). Architectural locks live in [`docs/plan/`](docs/plan/).

## License

Copyright 2026 fearjet44

Licensed under the Apache License, Version 2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
