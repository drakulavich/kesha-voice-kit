#!/usr/bin/env bash
set -euo pipefail
lscpu | grep -E 'Model name|^CPU\(s\)|^Flags' | tr ' ' '\n' | grep -E 'avx|vnni|amx|EPYC|Xeon' | tr '\n' ' '
python3 -m venv .venv310
.venv310/bin/python -m pip install -q "onnx-asr[cpu]==0.13.0" onnxruntime==1.31.0 soundfile
.venv/bin/python .github/scripts/gigaam/diagnose.py "$KESHA_GIGAAM_REFERENCE" dump
.venv310/bin/python .github/scripts/gigaam/diagnose.py "$KESHA_GIGAAM_REFERENCE" dump
