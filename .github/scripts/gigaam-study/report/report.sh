#!/usr/bin/env bash
# Scores the long runs with ru-it-stt-eval's own code, then everything with report.ts.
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
cat "$results"/*/*.cpu.txt
cd "$bench"
rm -rf data/results
bun "$here/to-eval.ts" "$results" data
jobs=()
for stem in joined-ru podlodka-454-fair podlodka-454 devzen-549; do "$py" -m stt_eval.evaluate "$stem" > /dev/null & jobs+=($!); done
for job in "${jobs[@]}"; do wait "$job"; done
bun "$here/report.ts" "$results" data/results | tee "$GITHUB_STEP_SUMMARY"
