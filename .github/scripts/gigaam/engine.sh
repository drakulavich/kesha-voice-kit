#!/usr/bin/env bash
set -euo pipefail
mkdir -p dump
export KESHA_GIGAAM_DUMP="$PWD/dump"
cd rust
cargo nextest run --no-capture -E 'test(token_ids_equal_onnx_asr)'
