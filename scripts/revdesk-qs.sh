#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
QS_BIN="${REVDESK_QS:-$(command -v qs || command -v quickshell || true)}"

if [[ -z "$QS_BIN" ]]; then
  echo "revdesk: Quickshell (qs) not found on PATH." >&2
  exit 5
fi

export REVDESK_APP_ROOT="$ROOT"
if [[ -z "${REVDESK_NODE:-}" ]]; then
  NODE_BIN="$(command -v node || true)"
  if [[ -n "$NODE_BIN" ]]; then
    export REVDESK_NODE="$NODE_BIN"
  fi
fi

exec "$QS_BIN" -p "$ROOT/quickshell" "$@"
