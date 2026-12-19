#!/usr/bin/env bash
# long.sh <dir> <set>: one recording through each setting, one process after another, so that peak memory is the setting's own.
set -euo pipefail
export STUDY_GIGAAM=$1/gigaam/model STUDY_ITEMS=$1/$2.jsonl
lscpu | grep 'Model name' | tee "out/$2.cpu.txt"
pass() {
  local log
  log=$(mktemp)
  echo "== $1 $2"
  STUDY_ASR=$1 STUDY_MODES=$2 STUDY_OUT=out/$3.$1.${2//:/-}.long.jsonl ./study --ignored --exact transcribe::study::study_run --nocapture > "$log" 2>&1 || { tail -30 "$log"; exit 1; }
  grep -E '^load|warning' "$log" | head -5
  jq -c '{mode, error, seconds, peakKb, passes: (.passes | length), chars: (.text | length)}' "out/$3.$1.${2//:/-}.long.jsonl"
}
for mode in vad:45 vad:60 vad:90 vad:120 fixed:20:3 fixed:25:2 fixed:25:3; do pass gigaam "$mode" "$2"; done
