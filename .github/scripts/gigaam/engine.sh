#!/usr/bin/env bash
set -euo pipefail
grep -m1 'model name' /proc/cpuinfo
cd rust
cargo nextest run --no-capture -E 'test(token_ids_equal_onnx_asr)'
