#!/usr/bin/env bash
# The smoke runs on the machine that built the engine, so it cannot see a glibc newer than users have (#1902).
set -euo pipefail

floor=2.39
symbols=$(objdump -T "${1:?usage: check-glibc-floor.sh <engine>}")
needed=$(grep -oE 'GLIBC_[0-9.]+' <<<"$symbols" | sed 's/GLIBC_//' | sort -uV | tail -n 1)
echo "glibc needed: $needed, promised: $floor"
if [ "$(printf '%s\n' "$needed" "$floor" | sort -V | tail -n 1)" != "$floor" ]; then
  echo "the engine needs glibc $needed, newer than $floor (Ubuntu 24.04):" >&2
  grep -F "GLIBC_$needed" <<<"$symbols" >&2
  exit 1
fi
