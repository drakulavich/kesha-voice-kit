#!/usr/bin/env bash
set -euo pipefail
H=https://huggingface.co/drakulavich
U=$H/parakeet-tdt-0.6b-ultra-onnx/resolve/main
P=$H/parakeet-tdt-0.6b-v3-onnx/resolve/main
get() { curl -fsSL --retry 5 --retry-all-errors -o "$1" "$2"; }
command -v ffmpeg >/dev/null || { sudo apt-get update -qq; sudo apt-get install -y -qq ffmpeg >/dev/null; }
mkdir -p m/u8 m/s8 m/sym fp wav
get m/u8/encoder-model.onnx "$U/encoder-model.int8.onnx"
get m/u8/decoder_joint-model.onnx "$U/decoder_joint-model.onnx"
get m/u8/nemo128.onnx "$P/nemo128.onnx"
get m/u8/vocab.txt "$P/vocab.txt"
echo '{"model_type": "nemo-conformer-tdt", "features_size": 128, "subsampling_factor": 8, "max_tokens_per_step": 10}' > m/u8/config.json
get fp/encoder-model.onnx "$U/encoder-model.onnx"
get fp/encoder-model.onnx.data "$U/encoder-model.onnx.data"
for k in s8 sym; do for f in decoder_joint-model.onnx nemo128.onnx vocab.txt config.json; do ln "m/u8/$f" "m/$k/$f"; done; done
for f in tests/fixtures/benchmark*/*.ogg; do ffmpeg -v error -i "$f" -ar 16000 -ac 1 "wav/$(basename "$f" .ogg).wav"; done
python3 -m venv v; v/bin/pip -q install onnx==1.23.2 onnxruntime==1.31.1 onnx-asr
v/bin/python spike/models.py
v/bin/python spike/vnni2.py
v/bin/pip -q install onnxruntime==1.24.4
v/bin/python spike/vnni2.py
