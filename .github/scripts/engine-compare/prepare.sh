#!/usr/bin/env bash
# kesha 2.10.0 as users install it, audio.cpp v0.9.8 with three pinned GGUF models, FLEURS ru_ru and en_us test sets.
set -euo pipefail
lscpu | grep -E 'Model name|^CPU\(s\)'
sudo apt-get update -q && sudo apt-get install -y -q time
bun add -g @drakulavich/kesha-voice-kit@2.10.0
kesha install
kesha status

mkdir -p "$INPUTS_DIR/audiocpp" "$INPUTS_DIR/models"
curl -fsSL --retry 3 https://github.com/0xShug0/audio.cpp/releases/download/v0.9.8/audio-v0.9.8-bin-ubuntu-x64-cpu.tar.gz | tar -xz -C "$INPUTS_DIR/audiocpp"
cli=$(find "$INPUTS_DIR/audiocpp" -name audiocpp_cli -type f)
"$cli" --version
echo "AUDIOCPP_CLI=$cli" >> "$GITHUB_ENV"

base=https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/6cfb9fb92f11caa4c99665eff95f9ed44daad818
while read -r sha path; do
  out="$INPUTS_DIR/models/$(basename "$path")"
  curl -fsSL --retry 3 -o "$out" "$base/$path"
  echo "$sha  $out" | sha256sum -c -
done <<'FILES'
50d4acd0c99b71cd16a8521c3ffc14aa95fc7363b85df8e7cb5dae0c6c5c1b06 Parakeet-TDT-0.6B-v3-GGUF/parakeet-tdt-0.6b-v3-q8_0.gguf
e226e58e8815918fe074bcaf0499b26d5f9028b1291ded192cfad0ef2eb6689a GigaAM-ASR-GGUF/gigaam-v3-e2e-rnnt-f16.gguf
8f51325379f1a82eb6b96af1c21e3e9ab1b93177ab95d7dd5e5d6af382ac9d3f GigaAM-ASR-GGUF/gigaam-multilingual-v2-rnnt-q8_0.gguf
FILES

rev=70bb2e84b976b7e960aa89f1c648e09c59f894dd
for lang in ru_ru en_us; do
  mkdir -p "$INPUTS_DIR/$lang"
  url="https://huggingface.co/datasets/google/fleurs/resolve/$rev/data/$lang"
  curl -fsSL --retry 3 -o "$INPUTS_DIR/$lang/test.tsv" "$url/test.tsv"
  curl -fsSL --retry 3 "$url/audio/test.tar.gz" | tar -xz -C "$INPUTS_DIR/$lang"
done
