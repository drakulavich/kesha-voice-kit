#!/usr/bin/env bash
set -euo pipefail
cd rust
cargo nextest run -E 'test(backend::) + test(transcribe::)'
