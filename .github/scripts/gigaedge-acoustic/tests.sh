#!/usr/bin/env bash
# The suite of rust/ci/run-cargo-test.sh, going on after a failure.
set -euo pipefail
source rust/ci/kokoro-env.sh "$KOKORO_CACHE"
cd rust
cargo nextest run --profile ci --no-fail-fast
if [ "$RUNNER_OS" != Linux ]; then
  for _ in 1 2 3 4 5; do cargo nextest run --profile ci --no-fail-fast -E 'binary(tts_gigaedge)'; done
fi
