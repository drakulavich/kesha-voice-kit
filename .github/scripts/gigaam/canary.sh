#!/usr/bin/env bash
# The canary's GigaAM test, the text of every benchmark clip, then the test with one word changed.
set -uo pipefail
cd rust
cargo nextest run --test gigaam_e2e --no-fail-fast; code=$?
for clip in ../tests/fixtures/benchmark/*.ogg; do
  echo "TEXT $(basename "$clip"): $(target/debug/kesha-engine transcribe --asr auto --lang ru -- "$clip" 2>/dev/null)"
done
sed -i 's/энтомологами/биологами/' tests/gigaam_e2e.rs
if cargo nextest run --test gigaam_e2e a_russian_clip; then echo "MUTATION survived"; code=1; else echo "MUTATION caught"; fi
exit "$code"
