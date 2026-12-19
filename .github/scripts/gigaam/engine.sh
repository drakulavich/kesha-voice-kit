#!/usr/bin/env bash
set -euo pipefail
cd rust
cargo nextest run --no-capture -E 'test(token_ids_equal_onnx_asr)'
