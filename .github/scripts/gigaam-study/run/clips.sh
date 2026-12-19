#!/usr/bin/env bash
# clips.sh <dir> <set>: every clip in one whole pass and through VAD, in one process.
set -euo pipefail
export STUDY_ASR=gigaam STUDY_GIGAAM=$1/gigaam/model STUDY_ITEMS=$1/$2.jsonl STUDY_MODES=vadedge:10,vadedge:20 STUDY_OUT=out/$2.clips.jsonl
KESHA_LOG=off ./study --ignored --exact transcribe::study::study_run --nocapture 2>/dev/null
wc -l "$STUDY_OUT"
