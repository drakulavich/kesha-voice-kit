#!/usr/bin/env bash
set -euo pipefail
grep -m1 "model name" /proc/cpuinfo
py=.venv/bin/python
[[ -x "$py" ]] || py=.venv/Scripts/python.exe
"$py" rust/tests/fixtures/regen-gigaam-reference.py "$KESHA_GIGAAM_REFERENCE" generated.json
cat generated.json
fixture=rust/tests/fixtures/gigaam-reference.json
if [[ -f "$fixture" ]]; then
  diff --strip-trailing-cr "$fixture" generated.json && echo "the committed fixture equals this run of onnx-asr"
else
  echo "no committed fixture yet: using this run's"
  cp generated.json "$fixture"
fi
