#!/usr/bin/env bash
# The engine's own detect-lang on every FLEURS test clip of one language (#1762).
set -euo pipefail
lang=$1
root="$RUNNER_TEMP/routing"
export KESHA_CACHE_DIR="$root/cache"
models="$KESHA_CACHE_DIR/models/lang-id-ecapa"
mkdir -p "$models" "$root/audio"
hf=https://huggingface.co
fetch() { curl -fsSL --retry 5 --retry-all-errors -o "$1" "$2"; }
for f in lang-id-ecapa.onnx lang-id-ecapa.onnx.data labels.json; do
  fetch "$models/$f" "$hf/drakulavich/SpeechBrain-coreml/resolve/41e60dea31b80ea5d4f9d9d9e818501ea184e568/$f" &
done
fetch "$root/engine" "https://github.com/drakulavich/kesha-voice-kit/releases/download/v2.10.0/kesha-engine-linux-x64" &
curl -fsSL --retry 5 --retry-all-errors -o "$root/test.tar.gz" "$hf/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/$lang/audio/test.tar.gz" &
for job in $(jobs -p); do wait "$job"; done
chmod +x "$root/engine"
tar -xzf "$root/test.tar.gz" -C "$root/audio"
"$root/engine" --version
one() {
  local out
  out=$("$ENGINE" detect-lang "$1" 2>/dev/null) || out='{"code":"FAILED","confidence":0}'
  echo "$out"
}
export -f one
export ENGINE="$root/engine"
find "$root/audio" -name '*.wav' -print0 | sort -z | xargs -0 -P "$(nproc)" -I{} bash -c 'one "$1"' _ {} > "detected-$lang.jsonl"
test "$(wc -l < "detected-$lang.jsonl")" -eq "$(find "$root/audio" -name '*.wav' | wc -l)"
jq -sc 'group_by(.code) | map({code: .[0].code, n: length, sure: (map(select(.confidence >= 0.8)) | length)}) | sort_by(-.n)' "detected-$lang.jsonl"
