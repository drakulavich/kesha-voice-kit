#!/usr/bin/env bash
# The suite of rust/ci/run-cargo-test.sh, going on after a failure.
set -euo pipefail
source rust/ci/kokoro-env.sh "$KOKORO_CACHE"
cd rust
cargo nextest run --profile ci --no-fail-fast
