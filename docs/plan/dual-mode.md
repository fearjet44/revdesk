# Revdesk — Dual mode (lock)

Locked 2026-09-04. Updated 2026-12-16 for Managed Hosted Workspaces (**Ready 4 Manuals**, `r4manuals.com`). Solo file-backed, no-auth is not a prototype and is not deleted.

Same editor, same change machine, same CLI verbs.

| | **Local Solo** | **Bound Origin** | **Managed Hosted Workspace** |
|---|---|---|---|
| Who | One person getting a controlled book into git | Editors sharing a bound GitHub/GitLab origin | Operator on a dedicated isolated `<slug>.r4manuals.com` workspace |
| Data | File-backed `REVDESK_DATA` on disk | Same layout, synced with a bound remote (`revdesk sync` / `push_on_launch`) | Isolated persistent volume (`/data/library`) inside a dedicated single-tenant container (optional bound remote backup) |
| Auth | **None** | Optional / bound-origin identities (`#48`) | One-time Setup code (`ADMIN_CLAIM_TOKEN`) + email/password + required Admin TOTP 2FA when `REVDESK_HOSTED=1` |
| Git | Optional local adapter (Slice 3b) | Fetch/push to private origin (never `--force`) | Local git history + `issued/` tags on persistent volume; optional private origin sync |
| Instrument | CLI `--file` and/or picker upload to local server | Picker upload (a path on the reviewer’s laptop is not the record) | Picker upload or composed memo (hashed SHA-256 on disk) |

Solo is the default. Setting `REVDESK_HOSTED=1` is what turns the managed hosted login wall on — not installing or running Revdesk locally. Do not make a login wall the only way to run Revdesk.

**Demo mode (`REVDESK_DEMO_MODE=1`):** Seeds a fresh workspace from the public practice `data/` library and displays a clear demo notice in the UI so prospects can try `demo.r4manuals.com` without touching real operator data.

Local `enabled: false` / no-`.git` stays: YAML launch, `git_skipped`, no tag.

Never `git push --force`. Never delete an `issued/` tag. UI still does not say Git.
