#!/usr/bin/env bash
# kesha 2.10.0 as users install it, GigaAM Multilingual v2 ONNX through onnx-asr, FLEURS and the mixed Russian-English sets.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
lscpu | grep -E 'Model name|^CPU\(s\)'
df -h "$HOME" | tail -1
sudo apt-get update -q && sudo apt-get install -y -q time ffmpeg
mkdir -p "$INPUTS_DIR"
python3 -m venv "$INPUTS_DIR/venv"
py="$INPUTS_DIR/venv/bin/python"
"$py" -m pip install -q "onnx-asr[cpu,hub]==0.13.0" onnxruntime==1.31.1 huggingface-hub soundfile pyarrow
"$py" -m pip freeze

fetch() { curl -fsSL --retry 3 -o "$INPUTS_DIR/$1" "$2"; }
fleurs() {
  mkdir -p "$INPUTS_DIR/$1"
  local url="https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/$1"
  fetch "$1/test.tsv" "$url/test.tsv"
  curl -fsSL --retry 3 "$url/audio/test.tar.gz" | tar -xz -C "$INPUTS_DIR/$1"
}
install_kesha() {
  bun add -g @drakulavich/kesha-voice-kit@2.10.0
  kesha install --vad
}
hf="$INPUTS_DIR/venv/bin/hf"
clips=https://huggingface.co/datasets/bond005/podlodka_speech/resolve/4a9161485a70ea849ccaa54a72faa9bfc0a60627/data
tagged=https://huggingface.co/datasets/YapayNet/cs-fleurs-tagged/resolve/ef88039305ca0b78ab1ccebc7425d2bb025c98fa/data
bench="$INPUTS_DIR/ru-it-stt-eval"
git init -q "$bench"
git -C "$bench" fetch -q --depth 1 https://github.com/vladmesh/ru-it-stt-eval 5954a34e3fa56bfea2d7fe35e387dcf9a3bd3a04
git -C "$bench" checkout -q FETCH_HEAD
mkdir -p "$bench/data/audio"

jobs=()
install_kesha & jobs+=($!)
"$hf" download istupakov/gigaam-multilingual-v2-onnx --revision 0e92fa547f4432217d92cbe3540dd909b8a7f98b --exclude '*fp16*' --local-dir "$INPUTS_DIR/gigaam" & jobs+=($!)
"$hf" download istupakov/silero-vad-onnx --revision 4eb445749f1adca3812a6a971e870c7d344d733d --local-dir "$INPUTS_DIR/silero" & jobs+=($!)
for lang in ru_ru en_us be_by kk_kz ky_kg uz_uz tg_tj az_az ka_ge hy_am; do fleurs "$lang" & jobs+=($!); done
# podlodka_speech's validation split is the same file as its test split.
for split in train test; do fetch "podlodka-$split.parquet" "$clips/$split-00000-of-00001.parquet" & jobs+=($!); done
fetch cs-fleurs.parquet "$tagged/test-00000-of-00001.parquet" & jobs+=($!)
fetch ru-it-stt-eval/data/audio/podlodka-454.mp3 https://feeds.soundcloud.com/stream/2226625610-podlodka-podlodka-454.mp3 & jobs+=($!)
fetch ru-it-stt-eval/data/audio/devzen-549.mp3 https://archive.org/download/devzen-podcast/devzen-0549-2026-08-12-c2750eab9c0a0d5b.mp3 & jobs+=($!)
for job in "${jobs[@]}"; do wait "$job"; done

kesha status
engine=$(find "$HOME/.cache/kesha" -name 'kesha-engine*' -type f -perm -u+x | head -1)
test -n "$engine"
cores=$(lscpu -p=CORE,SOCKET | grep -v '^#' | sort -u | wc -l)
echo "engine $engine, physical cores $cores"
{ echo "KESHA_ENGINE=$engine"; echo "THREADS=$cores"; echo "PYTHON=$py"; } >> "$GITHUB_ENV"
mkdir -p "$INPUTS_DIR/parakeet"
ln -s "$HOME"/.cache/kesha/models/parakeet-tdt-v3/* "$INPUTS_DIR/parakeet/"
echo '{"model_type": "nemo-conformer-tdt", "features_size": 128, "subsampling_factor": 8}' > "$INPUTS_DIR/parakeet/config.json"

(
  cd "$bench"
  sha256sum data/audio/*.mp3
  echo "4adf675d29922f45b6ed229e7b3f170f0c71022c64c72010f6f02deaa588649b  data/audio/devzen-549.mp3" | sha256sum -c -
  for stem in podlodka-454 devzen-549; do "$py" -m stt_eval.chunks "data/audio/$stem.mp3" --minutes 65; done
)
"$py" "$here/mixed-sets.py" "$INPUTS_DIR"
df -h "$HOME" | tail -1
