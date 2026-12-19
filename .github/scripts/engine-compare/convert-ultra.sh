#!/usr/bin/env bash
# Parakeet Ultra in audio.cpp's GGUF layout: v3's recipe (tools/gguf/parakeet_tdt_convert.py) over moondream's weights.
set -euo pipefail
src="$INPUTS_DIR/ultra-src"
mkdir -p "$src"
ultra=https://huggingface.co/moondream/parakeet-ultra/resolve/73175eb7aeb0d82f1e2a6b53b3aabc10a90bcd0b
v3=https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/resolve/541d1f99c6b0c3cd0b11a95167540bb8edefd82b
for f in model.safetensors tokenizer.json; do curl -fsSL --retry 3 -o "$src/$f" "$ultra/$f"; done
curl -fsSL --retry 3 -o "$src/processor_config.json" "$v3/processor_config.json"
curl -fsSL --retry 3 "$ultra/config.json" | jq '.encoder_config.subsampling_scale_mode = "config"' > "$src/config.json"
root=$(dirname "$AUDIOCPP_CLI")
for type in q8_0 f16; do
  "$root/audiocpp_gguf" --input "$src/model.safetensors" --root "$src" --family parakeet_tdt \
    --model-spec "$root/model_specs/parakeet_tdt.json" --output "$INPUTS_DIR/models/parakeet-ultra-$type.gguf" --type "$type"
done
rm -r "$src"
ls -l "$INPUTS_DIR/models"
