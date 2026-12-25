#!/usr/bin/env bash
set -euo pipefail
H=https://huggingface.co/drakulavich
get() { curl -fsSL --retry 5 --retry-all-errors -o "$1" "$2"; }
get nemo128.onnx $H/parakeet-tdt-0.6b-v3-onnx/resolve/f877faf64cc7b798be01c0fe07d1db7117d9bbdf/nemo128.onnx
get parakeet.onnx $H/parakeet-tdt-0.6b-ultra-onnx/resolve/2358d15a9854003c81547067b9f619c64c2696cd/encoder-model.int8.onnx
echo "8124da5362adb8d340a02c0a7a4d5f02946592401651a3f3e75beb6f245181f1  parakeet.onnx" | sha256sum -c
command -v ffmpeg >/dev/null || { sudo apt-get update -qq; sudo apt-get install -y -qq ffmpeg >/dev/null; }
python3 -m venv v; v/bin/pip -q install onnx==1.23.2 onnxruntime==1.31.1
v/bin/python spike/vnni.py nemo128.onnx parakeet.onnx 'tests/fixtures/benchmark*/0[1-5]*.ogg' | tee out.txt
v/bin/pip -q install onnxruntime==1.24.4
v/bin/python spike/vnni.py nemo128.onnx parakeet.onnx 'tests/fixtures/benchmark/01*.ogg' | tee -a out.txt
{ echo '```'; cat out.txt; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
