#!/usr/bin/env bash
set -euo pipefail
cd rust
cargo test --release --lib --no-run --message-format=json | jq -r 'select(.executable != null and .target.name == "kesha_engine") | .executable' | tee executable.txt
test "$(wc -l < executable.txt)" -eq 1
cp "$(cat executable.txt)" ../study
