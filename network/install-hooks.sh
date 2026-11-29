#!/usr/bin/env bash
#
# One-time (idempotent) local setup for this repo:
#
#   1. install network/hooks/pre-commit, which refreshes the device snapshot
#      on every commit
#   2. register the sops merge driver that .gitattributes refers to
#
# Neither can live in the repo alone. Git will not run a hook straight out of a
# tracked directory, and a merge driver is a local config setting on purpose -
# it names a command to execute, so git refuses to take it from a cloned file.
# Without this script both are copied in by hand and quietly drift.
#
#   ./network/install-hooks.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

# --git-common-dir, not --git-dir: worktrees each have their own git dir but
# share one hooks directory, so installing from any worktree covers them all.
HOOKS="$(git rev-parse --git-common-dir)/hooks"
mkdir -p "$HOOKS"

if cmp -s network/hooks/pre-commit "$HOOKS/pre-commit"; then
  log "pre-commit hook already current"
else
  install -m 0755 network/hooks/pre-commit "$HOOKS/pre-commit"
  log "installed pre-commit hook -> $HOOKS/pre-commit"
fi

git config merge.sops.name "three-way merge of SOPS-sealed files, on their plaintext"
git config merge.sops.driver './network/sops-merge.sh %O %A %B %L %P'
log "registered merge driver 'sops' (see .gitattributes)"

# plain/ views are sealed too; decrypt them for `git diff` / `git log -p` so the
# drift they exist to show stays readable. Needs the age key locally.
git config diff.sops.textconv 'sops --decrypt --input-type binary --output-type binary'
# No cachetextconv: it would store the decrypted text in refs/notes/textconv.
git config --unset diff.sops.cachetextconv 2>/dev/null || true
log "registered diff driver 'sops' (readable diffs of network/plain/)"

command -v sops >/dev/null \
  || log "note: sops is not on PATH — the merge driver will report conflicts it cannot resolve"

log "done"
