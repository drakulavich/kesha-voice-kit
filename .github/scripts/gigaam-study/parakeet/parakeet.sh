#!/usr/bin/env bash
# parakeet.sh <dir> <set>: Parakeet int8 in windows under the 400 s its encoder takes, and at lengths around that limit.
set -euo pipefail
export STUDY_ASR=parakeet STUDY_GIGAAM=unused STUDY_ITEMS=$1/$2.jsonl
lscpu | grep 'Model name' | tee "out/$2.cpu.txt"
for mode in fixed:300:5 fixed:395:5 fixed:405:5; do
  STUDY_MODES=$mode STUDY_OUT=out/$2.parakeet.${mode//:/-}.long.jsonl ./study --ignored --exact transcribe::study::study_run --nocapture > log.txt 2>&1 || { tail -30 log.txt; exit 1; }
  grep -c 'ASR chunk .* failed' log.txt || true
  jq -c '{mode, error, seconds, peakKb, passes: (.passes | length), chars: (.text | length)}' "out/$2.parakeet.${mode//:/-}.long.jsonl"
done
