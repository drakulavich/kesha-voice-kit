#!/usr/bin/env bash
# Parakeet Ultra in matching precisions: fp32 and two int8 recipes for ONNX Runtime, F32 and Q8_0 for audio.cpp.
set -euo pipefail
src="$INPUTS_DIR/ultra-src"
mkdir -p "$src"
ultra=https://huggingface.co/moondream/parakeet-ultra/resolve/73175eb7aeb0d82f1e2a6b53b3aabc10a90bcd0b
v3=https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/resolve/541d1f99c6b0c3cd0b11a95167540bb8edefd82b
curl -fsSL --retry 3 -o "$src/half.safetensors" "$ultra/model.safetensors"
curl -fsSL --retry 3 -o "$src/tokenizer.json" "$ultra/tokenizer.json"
curl -fsSL --retry 3 -o "$src/processor_config.json" "$v3/processor_config.json"
curl -fsSL --retry 3 "$ultra/config.json" | jq '.encoder_config.subsampling_scale_mode = "config"' > "$src/config.json"
python3 -m venv "$INPUTS_DIR/venv"
py="$INPUTS_DIR/venv/bin/python"
"$py" -m pip install -q numpy safetensors onnx==1.23.2 onnxruntime==1.31.1
"$py" .github/scripts/engine-compare/widen.py "$src/half.safetensors" "$src/model.safetensors"
rm "$src/half.safetensors"
root=$(dirname "$AUDIOCPP_CLI")
for pair in orig:f32 q8_0:q8_0; do
  "$root/audiocpp_gguf" --input "$src/model.safetensors" --root "$src" --family parakeet_tdt \
    --model-spec "$root/model_specs/parakeet_tdt.json" --output "$INPUTS_DIR/models/parakeet-ultra-${pair#*:}.gguf" --type "${pair%:*}"
done
rm -r "$src"

fp32="$HOME/.cache/kesha/models/parakeet-tdt-v3"
matmul="$INPUTS_DIR/int8-matmul/models/parakeet-tdt-v3"
conv29="$INPUTS_DIR/int8-conv29/models/parakeet-tdt-v3"
for dir in "$matmul" "$conv29"; do
  mkdir -p "$dir"
  cp "$fp32/nemo128.onnx" "$fp32/vocab.txt" "$dir/"
  touch "$dir/encoder-model.onnx.data"
done
# wothers: per-channel QInt8, MatMul only. Masterx: the int8 decoder, the encoder is quantized here.
wothers=https://huggingface.co/wothers/parakeet-tdt-0.6b-ultra-onnx-int8/resolve/94623be6449a7beb0ea62b85104d3be45b93ed9e
masterx=https://huggingface.co/Masterx/parakeet-tdt-0.6b-ultra-onnx/resolve/99b09f030a5a6efeaa13cf2cf54592100ce2c3f1
curl -fsSL --retry 3 -o "$matmul/encoder-model.onnx" "$wothers/encoder-model.int8.onnx"
curl -fsSL --retry 3 -o "$matmul/decoder_joint-model.onnx" "$wothers/decoder_joint-model.int8.onnx"
curl -fsSL --retry 3 -o "$conv29/decoder_joint-model.onnx" "$masterx/decoder_joint-model.int8.onnx"
sha256sum -c - <<SUMS
c5f5dc8d8ef05288aaebe22e726f6f844dc2a3cb7abb49952567d8467d8a693c  $matmul/encoder-model.onnx
17608863527824bf3a2f0be639c19d532233eedeb77ca5347a4b147c2abc35e7  $matmul/decoder_joint-model.onnx
2276a335d4c8dc48686e931475a634595954956427d485830e1214c0d1a18d07  $conv29/decoder_joint-model.onnx
SUMS
"$py" .github/scripts/engine-compare/quantize.py "$fp32/encoder-model.onnx" "$conv29/encoder-model.onnx"

engine=$(find "$HOME/.cache/kesha" -name 'kesha-engine*' -type f -perm -u+x | head -1)
test -n "$engine"
cores=$(lscpu -p=CORE,SOCKET | grep -v '^#' | sort -u | wc -l)
echo "engine $engine, physical cores $cores"
{ echo "KESHA_ENGINE=$engine"; echo "THREADS=$cores"; } >> "$GITHUB_ENV"
ls -l "$INPUTS_DIR/models" "$matmul" "$conv29" "$fp32"
