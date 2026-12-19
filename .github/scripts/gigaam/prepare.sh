#!/usr/bin/env bash
set -euo pipefail
rust/ci/download-gigaam.sh "$KESHA_GIGAAM_REFERENCE" & download=$!
(
  "$(command -v python3 || command -v python)" -m venv .venv
  py=.venv/bin/python
  [[ -x "$py" ]] || py=.venv/Scripts/python.exe
  "$py" -m pip install -q "onnx-asr[cpu]==0.13.0" onnxruntime==1.31.1 soundfile
  "$py" -m pip freeze
) & venv=$!
(cd rust && cargo nextest run --no-run)
wait "$download"
wait "$venv"
