#!/usr/bin/env bash
#
# Git merge driver for the SOPS-sealed files in network/secrets/.
#
# sops encrypts with a fresh random nonce on every run, so sealing the SAME
# plaintext twice produces byte-different ciphertext. Git sees two unrelated
# binary blobs and calls it a conflict. This is not hypothetical: two branches
# whose pre-commit hooks both snapshotted the network after the same device
# change collided in exactly this way, and the conflict was pure nonce churn -
# the underlying configs were identical.
#
# That conflict is also dangerous to resolve by eye. The files are ciphertext,
# so "take theirs" and "take ours" look equally arbitrary, and one of them can
# silently discard a real firewall or DNS change. The only honest way to decide
# is to decrypt and compare, which is what this does: a normal three-way merge,
# performed on the plaintext instead of the ciphertext.
#
#   both sides decrypt the same          -> nonce churn, keep ours
#   only one side changed the plaintext  -> take that side
#   both sides changed it, differently   -> a real conflict, hand it back
#
# Registered by network/install-hooks.sh; wired up in .gitattributes.
# Git invokes it from the top of the working tree.

set -uo pipefail

ancestor=$1 ours=$2 theirs=$3 path=${5:-network/secrets/?}

note() { printf '\033[1;34m[sops-merge]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[sops-merge]\033[0m %s\n' "$*" >&2; }

plain() {
  # An absent or empty side is legitimate (add/add, or a deletion). Report it as
  # a distinct value rather than as a decryption failure.
  [[ -s "$1" ]] || { printf '<<absent>>'; return 0; }
  # Decrypt to a file and check sops' OWN exit status. Piping it straight into
  # shasum looks equivalent and is not: a failed decrypt writes nothing, shasum
  # cheerfully hashes the empty stream, and every failure then compares equal to
  # every other failure. The first version of this did exactly that and "merged"
  # deliberately corrupted ciphertext with exit 0 - a silent restore-nothing.
  local tmp rc
  tmp=$(mktemp)
  sops -d --input-type binary --output-type binary "$1" > "$tmp" 2>/dev/null
  rc=$?
  if (( rc != 0 )) || [[ ! -s "$tmp" ]]; then
    rm -f "$tmp"
    return 1
  fi
  shasum -a 256 < "$tmp"
  rm -f "$tmp"
}

command -v sops >/dev/null || {
  fail "sops not installed — cannot compare $path, leaving it conflicted"
  exit 1
}

# `|| x=""` matters: plain() returns non-zero when sops could not read the file,
# and an empty value is what the guard below tests for.
a=$(plain "$ancestor") || a=""
o=$(plain "$ours")     || o=""
t=$(plain "$theirs")   || t=""

# A blank hash means sops could not read the file: no age key, or genuinely
# corrupt ciphertext. Either way, guessing would be worse than stopping.
if [[ -z "$o" || -z "$t" ]]; then
  fail "could not decrypt both sides of $path (age key missing?) — leaving it conflicted"
  exit 1
fi

if [[ "$o" == "$t" ]]; then
  note "$path: identical plaintext, ciphertext differs only by nonce — keeping ours"
  exit 0
fi

if [[ -n "$a" && "$o" == "$a" ]]; then
  note "$path: only their side changed the config — taking theirs"
  cat "$theirs" > "$ours"
  exit 0
fi

if [[ -n "$a" && "$t" == "$a" ]]; then
  note "$path: only our side changed the config — keeping ours"
  exit 0
fi

fail "$path: both sides changed the config differently — this is a REAL conflict."
fail "  compare them with:"
fail "    git show :2:$path | sops -d --input-type binary --output-type binary /dev/stdin"
fail "    git show :3:$path | sops -d --input-type binary --output-type binary /dev/stdin"
exit 1
