#!/usr/bin/env bash
set -euo pipefail
fixture=rust/tests/fixtures/gigaam-reference.json
first=$(grep -o '"ids": \[[0-9]*, [0-9]*,' "$fixture" | head -1)
bun scripts/mutate.ts "$fixture" "$first" "\"ids\": [7, 7," cargo nextest run --manifest-path rust/Cargo.toml -E 'test(token_ids_equal_onnx_asr)'
