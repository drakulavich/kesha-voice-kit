#!/usr/bin/env bash
# measure/1833: the same Engine and runner under each ONNX Runtime threading setting; "default" runs twice to show drift.
set -euo pipefail
lscpu | grep -E '^(Model name|CPU\(s\)|Thread|Core)'
for variant in "default:" "threads-1:KESHA_MEASURE_THREADS=1" "threads-4:KESHA_MEASURE_THREADS=4" \
  "no-spin:KESHA_MEASURE_SPINNING=0" "threads-4-no-spin:KESHA_MEASURE_THREADS=4 KESHA_MEASURE_SPINNING=0" "default-again:"; do
  read -r -a settings <<<"${variant#*:}"
  for set in benchmark-en benchmark; do
    echo
    echo "### ${variant%%:*} ${set}"
    env "${settings[@]}" bun scripts/serve-latency.ts "tests/fixtures/${set}" --runs 30 --stages
  done
done
