#!/usr/bin/env bash
# prepare.sh <dir> <set>...: the models and the audio of these sets, as 16 kHz mono WAV, with a list per set.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dir=$1
shift
mkdir -p "$dir"
chmod +x study
lscpu | grep -E 'Model name|^CPU\(s\)'
free -m
sudo apt-get update -q && sudo apt-get install -y -q ffmpeg libopus0
# The same pinned model as the reference test, without its clips.
sed -E '/^clips /d; /  clips\//d' rust/ci/download-gigaam.sh > "$dir/download.sh"
jobs=()
bash "$dir/download.sh" "$dir/gigaam" & jobs+=($!)
./study --ignored --exact transcribe::study::study_install --nocapture & jobs+=($!)
fleurs() {
  mkdir -p "$dir/$1"
  local url="https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/$1"
  curl -fsSL --retry 3 -o "$dir/$1/$2.tsv" "$url/$2.tsv"
  curl -fsSL --retry 3 "$url/audio/$2.tar.gz" | tar -xz -C "$dir/$1"
}
episode() {
  curl -fsSL --retry 3 -o "$dir/$1.mp3" "$2"
  sha256sum "$dir/$1.mp3"
  ffmpeg -v error -y -i "$dir/$1.mp3" -t 3900 -ac 1 -ar 16000 -c:a pcm_s16le "$dir/$1.wav"
}
for set in "$@"; do
  case $set in
    podlodka-454) episode "$set" https://feeds.soundcloud.com/stream/2226625610-podlodka-podlodka-454.mp3 & jobs+=($!) ;;
    devzen-549) episode "$set" https://archive.org/download/devzen-podcast/devzen-0549-2026-08-12-c2750eab9c0a0d5b.mp3 & jobs+=($!) ;;
    joined-ru) fleurs ru_ru test & jobs+=($!) ;;
    *) for split in test dev; do fleurs "$set" "$split" & jobs+=($!); done ;;
  esac
done
for job in "${jobs[@]}"; do wait "$job"; done
if [[ -f "$dir/devzen-549.mp3" ]]; then
  echo "4adf675d29922f45b6ed229e7b3f170f0c71022c64c72010f6f02deaa588649b  $dir/devzen-549.mp3" | sha256sum -c -
fi
for set in "$@"; do bun "$here/items.ts" "$dir" "$set"; done
