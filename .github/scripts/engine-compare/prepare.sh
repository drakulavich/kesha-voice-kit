#!/usr/bin/env bash
# kesha 2.10.0 as users install it, audio.cpp v0.9.8 (portable build: the other one dies with SIGILL on EPYC 7763), FLEURS ru_ru and en_us test sets.
set -euo pipefail
lscpu | grep -E 'Model name|^CPU\(s\)'
sudo apt-get update -q && sudo apt-get install -y -q time
bun add -g @drakulavich/kesha-voice-kit@2.10.0
kesha install
kesha status

mkdir -p "$INPUTS_DIR/audiocpp" "$INPUTS_DIR/models"
curl -fsSL --retry 3 https://github.com/0xShug0/audio.cpp/releases/download/v0.9.8/audio-v0.9.8-bin-ubuntu-x64-cpu-portable.tar.gz | tar -xz -C "$INPUTS_DIR/audiocpp"
cli=$(find "$INPUTS_DIR/audiocpp" -name audiocpp_cli -type f)
"$cli" --version
echo "AUDIOCPP_CLI=$cli" >> "$GITHUB_ENV"

rev=70bb2e84b976b7e960aa89f1c648e09c59f894dd
for lang in ru_ru en_us; do
  mkdir -p "$INPUTS_DIR/$lang"
  url="https://huggingface.co/datasets/google/fleurs/resolve/$rev/data/$lang"
  curl -fsSL --retry 3 -o "$INPUTS_DIR/$lang/test.tsv" "$url/test.tsv"
  curl -fsSL --retry 3 "$url/audio/test.tar.gz" | tar -xz -C "$INPUTS_DIR/$lang"
done
