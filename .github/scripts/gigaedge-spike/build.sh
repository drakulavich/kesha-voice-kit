#!/usr/bin/env bash
# Release engines of the same profile: `before` has no GigaEdge code, `after` calls it.
set -euo pipefail
base="${1:?base commit}"
ext=""; [ "$RUNNER_OS" = Windows ] && ext=.exe
mkdir -p engines
git worktree add -q ../before "$base"
for tree in ../before .; do
  name=before; [ "$tree" = . ] && name=after
  (cd "$tree/rust" && cargo build --release --target "$ENGINE_TARGET" --no-default-features --features "$ENGINE_FEATURES" --target-dir "$GITHUB_WORKSPACE/rust/target")
  cp "rust/target/$ENGINE_TARGET/release/kesha-engine$ext" "engines/$name$ext"
done
