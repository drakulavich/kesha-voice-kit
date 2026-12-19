#!/usr/bin/env bash
# The release build of this commit, alone in a directory with its sidecars, marked as the CLI's pinned version.
set -euo pipefail
dir="$RUNNER_TEMP/engine/bin"; mkdir -p "$dir"
(cd rust && cargo build --release --no-default-features --features "$ENGINE_FEATURES")
ext=""; [ "$RUNNER_OS" = Windows ] && ext=.exe
cp "rust/target/release/kesha-engine$ext" "$dir/"
if [ "$RUNNER_OS" = macOS ]; then
  for name in say-avspeech kesha-textlang; do
    cp "$(find rust/target/release/build -name "$name" -type f -print -quit)" "$dir/$name"
  done
fi
bin="$dir/kesha-engine$ext"
[ "$RUNNER_OS" = Windows ] && bin=$(cygpath -m "$bin")
echo "KESHA_ENGINE_BIN=$bin" >> "$GITHUB_ENV"
KESHA_ENGINE_BIN="$bin" bun .github/scripts/mark-engine-version.ts
