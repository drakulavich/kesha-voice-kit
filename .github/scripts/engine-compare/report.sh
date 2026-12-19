#!/usr/bin/env bash
# Scores the mixed sets with ru-it-stt-eval's own code, then everything else with report.ts.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
results=$PWD/results
bench=$RUNNER_TEMP/ru-it-stt-eval
git init -q "$bench"
git -C "$bench" fetch -q --depth 1 https://github.com/vladmesh/ru-it-stt-eval 5954a34e3fa56bfea2d7fe35e387dcf9a3bd3a04
git -C "$bench" checkout -q FETCH_HEAD
python3 -m venv "$RUNNER_TEMP/venv"
py=$RUNNER_TEMP/venv/bin/python
"$py" -m pip install -q jiwer==3.1.0 pyyaml==6.0.3 rapidfuzz==3.14.5 httpx==0.28.1

cd "$bench"
evaluate() { "$py" -m stt_eval.evaluate "$@"; }
{
  echo "### The author's Parakeet v3, scored again from the author's transcripts"
  echo "report.md has 15.8% lenient on podlodka-454-fair and 13.6% on podlodka-454."
  echo
  evaluate podlodka-454-fair --runs-stem podlodka-454 | grep -E '^\| run|^\|---|or-parakeet-v3'
  echo
  evaluate podlodka-454 | grep -E '^\| run|^\|---|or-parakeet-v3'
  rm -r data/transcripts data/results
  mkdir data/transcripts
  bun "$here/to-transcripts.ts" "$results" data
  for stem in podlodka-454-fair podlodka-454 devzen-549 podlodka-clips cs-fleurs; do
    echo
    echo "### $stem, our runs"
    echo
    runs=$stem
    if [ "$stem" = podlodka-454-fair ]; then runs=podlodka-454; fi
    evaluate "$stem" --runs-stem "$runs"
  done
  mkdir -p "$results/scores"
  cp data/results/*.scores.json data/reference/podlodka-454.ref.jsonl data/reference/devzen-549.ref.jsonl "$results/scores/"
  echo
  bun "$here/report.ts" "$results"
} | tee -a "$GITHUB_STEP_SUMMARY"
