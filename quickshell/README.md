# Revdesk Quickshell Prototype (Omarchy / Wayland)

Native Qt Quick / Quickshell desktop shell prototype for Revdesk (`fearjet44/revdesk#42`), talking directly to the local Revdesk `/api/*` HTTP surface with zero webview.

## Run

```sh
npm run qs
# or directly:
./scripts/revdesk-qs.sh
```

Point at a private library or an already-running desk server:

```sh
REVDESK_DATA=/path/to/private-library npm run qs
REVDESK_API_URL=http://127.0.0.1:5173 npm run qs
```

By default `Backend.qml` spawns `node --experimental-strip-types server/standalone.ts --api-only --port 0` with `REVDESK_EXIT_ON_STDIN_CLOSE=1` on a loopback port and tears it down automatically when the window closes.

## What works in this prototype

- **Desk overview (`HomeView.qml`)**: Library summary cards, manuals list, and open change packages.
- **Manuals & Sections (`ManualView.qml`, `SectionView.qml`)**: Control class/surface badges, active TR strip, managed-page badges (ROR/LEP/LES/TOC), page ledger stamps, warm-paper leaf reading, Crew Findings list, Reference PDF launch, and inline **Start change** (`TR` or `Full Revision`).
- **Change Desk (`ChangeView.qml`)**: Workflow transitions (`Submit for review`, `Approve`, `Return to edit`), warm-paper Markdown editor (`Ctrl+S` save), and line-by-line Review Diff with inline review queries.
- **Issued Revisions (`IssueView.qml`)**: Effective date, approving instrument (including `not-on-file` baseline handling), artifact SHA-256, incorporated TRs, and Reference / Regulator PDF buttons.
- **Prerequisites (`DoctorView.qml`)**: Live tool check (`chrome`, `qpdf`, `poppler`, `git`) and missing-override reporting.

## Keyboard shortcuts

- `Ctrl+K` — Focus left-rail filter
- `Ctrl+R` — Refresh desk
- `Ctrl+S` — Save edited working section
- `Ctrl+1` / `Ctrl+2` — Desk overview / Prerequisites
- `Esc` — Clear rail filter

## Verification

```sh
npm run test:qs
```
