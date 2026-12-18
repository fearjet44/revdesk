# Hosted workspace runbook

Operations guide for isolated single-tenant managed workspaces (`REVDESK_HOSTED=1`, Ready 4 Manuals). Solo local file-backed mode needs none of this.

The container image bundles both the server (`/app/dist-server/server.mjs`) and the CLI (`/app/dist-server/cli.mjs`, exposed on `PATH` as `revdesk`). It runs as the unprivileged `node` user (`uid=1000`, `gid=1000`).

## Volume layout

Mount one persistent volume per tenant at `/data`:

```text
/data/
  library/          # REVDESK_DATA — git-backed manuals library
    manuals/
    control/
    artifacts/
    .revdesk/
    .git/
  .revdesk-auth/    # REVDESK_AUTH_DIR default — auth.json (0600 inside 0700 dir)
```

Keep `.revdesk-auth/` **outside** `REVDESK_DATA` so password hashes, TOTP secrets, recovery-code hashes, and session tokens never enter the tenant's git history or any bound remote sync.

## Ownership safety (always run as `node`)

Interactive container shells (for example `ssh` / `exec` consoles) often attach as `root` (`uid=0`). Running any write command as `root` can leave root-owned files or git objects on `/data`, which causes the `node` server process to fail or crash-loop on startup.

- Mutating CLI commands (`hosted stage`, `hosted reset-mfa`, `hosted resend-welcome`, `ingest`) refuse to run as `root` (exit `4`) in hosted/demo mode or against a non-root-owned library.
- Always drop to `node` when running operator commands:

```sh
su -s /bin/sh node -c 'revdesk hosted status'
# or with docker/podman:
docker exec -u node <container> revdesk hosted status
```

- If a newly attached empty volume mounts owned by `root`, fix ownership **once** before starting the service or staging files:

```sh
chown -R node:node /data
```

## Ops-only DFY manual staging (before admin claim)

Stage an operator's `.docx` manual into `/data/library` **before** they claim their administrator seat so their first login shows their real manual ready for review.

1. Copy the operator's `.docx` into a temporary path readable by `node` (for example `/tmp/manual.docx`).
2. Stage it as `node`:

```sh
su -s /bin/sh node -c 'revdesk hosted stage /tmp/manual.docx'
```

`hosted stage`:
- Refuses `root` execution (exit `4`) and demo mode (`REVDESK_DEMO_MODE=1`, exit `4`).
- Verifies `.revdesk-auth/` is isolated outside `REVDESK_DATA` before touching disk.
- Refuses workspaces whose admin has already claimed their seat (exit `4`) unless `--allow-claimed` is explicitly passed.
- Bootstraps an empty `/data/library` (including `.git`, `manuals/`, `control/`, `artifacts/`, `.revdesk/`) if the server has not booted yet.
- Imports the `.docx` with source text (same completeness gate as `revdesk ingest`) and snapshots it into a clean git commit.
- Runs `revdesk hosted verify` immediately after ingest and returns exit `2` if any check fails.

Optional flags: `--replace` (replace an existing manual that has no changes/launches), `--accept-gaps` (import below the 98%/95% completeness gate and record the gaps in `control/ingest/<id>.yaml`), `--allow-claimed`, `--uid <N>`, `--gid <N>`, `--json`.

3. Remove the temporary upload from `/tmp`:

```sh
rm -f /tmp/manual.docx
```

4. When the operator opens their welcome claim link and completes onboarding, the staged manual is already listed in their workspace. Never store real operator manuals in the `revdesk` source repository.

## Provisioning verification

Run `revdesk hosted verify` after provisioning a volume, staging a manual, or upgrading an image:

```sh
su -s /bin/sh node -c 'revdesk hosted verify'
# Machine-readable output (safe to run read-only even from a root shell):
revdesk hosted verify --uid 1000 --gid 1000 --json
```

Checks performed:

| Check | What it verifies |
|---|---|
| `runtime_user` | Confirms non-root execution (warns if `verify` itself is run as `root`). |
| `auth_isolation` | `REVDESK_AUTH_DIR` (resolved through symlinks) is outside `REVDESK_DATA`, and no `.revdesk-auth` or `auth.json` exists or is tracked inside the library. |
| `data_layout` | `manuals/`, `control/`, `artifacts/`, `.revdesk/`, `.revdesk/git.yaml`, and `.gitattributes` exist and are accessible. |
| `ownership` | Shared volume root, `REVDESK_DATA` (including `.git/`), and `REVDESK_AUTH_DIR` contain no root-owned files or `uid`/`gid` mismatches (override with `--uid`/`--gid` or `REVDESK_EXPECTED_UID`/`REVDESK_EXPECTED_GID`). |
| `auth_permissions` | `.revdesk-auth/` (`0700`) and `auth.json` (`0600`) are not accessible to group or other users. |
| `auth_state` | When `auth.json` exists, confirms valid schema and reports claimed vs. unclaimed state (never prints secrets). |
| `git_integrity` | `git.yaml` enabled, `.git` lives directly in `REVDESK_DATA`, `HEAD` resolves, `git fsck --no-dangling --full` passes, no disallowed files outside the library prefixes, `issued/` tags match their recorded `source_commit` (never auto-moved), and unclaimed workspaces are clean. |
| `library_readable` | `Repo.listManuals()` loads cleanly and reports the manual count. |

Exit code is `0` when all checks pass (warnings do not fail the check) and `2` when any check fails.

## Other hosted CLI commands

```sh
revdesk hosted status [--json]
revdesk hosted resend-welcome [--email <addr>] [--json]
revdesk hosted reset-mfa [--json]
```
