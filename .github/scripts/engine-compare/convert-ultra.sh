#!/usr/bin/env bash
# Parakeet Ultra in matching precisions: fp32 and int8 for ONNX Runtime, F32 and Q8_0 for audio.cpp.
set -euo pipefail
src="$INPUTS_DIR/ultra-src"
mkdir -p "$src"
ultra=https://huggingface.co/moondream/parakeet-ultra/resolve/73175eb7aeb0d82f1e2a6b53b3aabc10a90bcd0b
v3=https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/resolve/541d1f99c6b0c3cd0b11a95167540bb8edefd82b
curl -fsSL --retry 3 -o "$src/half.safetensors" "$ultra/model.safetensors"
curl -fsSL --retry 3 -o "$src/tokenizer.json" "$ultra/tokenizer.json"
curl -fsSL --retry 3 -o "$src/processor_config.json" "$v3/processor_config.json"
curl -fsSL --retry 3 "$ultra/config.json" | jq '.encoder_config.subsampling_scale_mode = "config"' > "$src/config.json"
pip install -q numpy safetensors
python3 .github/scripts/engine-compare/widen.py "$src/half.safetensors" "$src/model.safetensors"
rm "$src/half.safetensors"
root=$(dirname "$AUDIOCPP_CLI")
for pair in orig:f32 q8_0:q8_0; do
  "$root/audiocpp_gguf" --input "$src/model.safetensors" --root "$src" --family parakeet_tdt \
    --model-spec "$root/model_specs/parakeet_tdt.json" --output "$INPUTS_DIR/models/parakeet-ultra-${pair#*:}.gguf" --type "${pair%:*}"
done
rm -r "$src"

fp32="$HOME/.cache/kesha/models/parakeet-tdt-v3"
int8="$INPUTS_DIR/int8-cache/models/parakeet-tdt-v3"
mkdir -p "$int8"
cp "$fp32/nemo128.onnx" "$fp32/vocab.txt" "$int8/"
touch "$int8/encoder-model.onnx.data"
onnx=https://huggingface.co/Masterx/parakeet-tdt-0.6b-ultra-onnx/resolve/99b09f030a5a6efeaa13cf2cf54592100ce2c3f1
curl -fsSL --retry 3 -o "$int8/encoder-model.onnx" "$onnx/encoder-model.int8.onnx"
curl -fsSL --retry 3 -o "$int8/decoder_joint-model.onnx" "$onnx/decoder_joint-model.int8.onnx"
sha256sum -c - <<SUMS
46e78f85f1ae43b43bd359889c966da5c7ca401df60a42eeffc2e7699b357ba6  $int8/encoder-model.onnx
2276a335d4c8dc48686e931475a634595954956427d485830e1214c0d1a18d07  $int8/decoder_joint-model.onnx
SUMS

engine=$(find "$HOME/.cache/kesha" -name 'kesha-engine*' -type f -perm -u+x | head -1)
test -n "$engine"
cores=$(lscpu -p=CORE,SOCKET | grep -v '^#' | sort -u | wc -l)
echo "engine $engine, physical cores $cores"
{ echo "KESHA_ENGINE=$engine"; echo "INT8_CACHE=$INPUTS_DIR/int8-cache"; echo "THREADS=$cores"; } >> "$GITHUB_ENV"
ls -l "$INPUTS_DIR/models" "$int8" "$fp32"
