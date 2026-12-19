#!/usr/bin/env bash
# The same sentences in the 2.10.0 Russian male voice and in this commit's, as WAV.
set -euo pipefail
new=$KESHA_ENGINE_BIN
old="$RUNNER_TEMP/old/kesha-engine-linux-x64"
gh release download v2.10.0 -R drakulavich/kesha-voice-kit -p kesha-engine-linux-x64 -D "$RUNNER_TEMP/old"
chmod +x "$old"
mkdir -p heard
KESHA_CACHE_DIR="$RUNNER_TEMP/cache-old" "$old" install --tts ru
KESHA_CACHE_DIR="$RUNNER_TEMP/cache-new" "$new" install --tts ru
n=0
while IFS= read -r text; do
  n=$((n + 1)); id=$(printf %02d "$n")
  KESHA_CACHE_DIR="$RUNNER_TEMP/cache-old" "$old" say --voice ru-vosk-m02 --out "heard/$id-old-m02.wav" "$text"
  for voice in m01 f01; do
    KESHA_CACHE_DIR="$RUNNER_TEMP/cache-new" "$new" say --voice "ru-giga-$voice" --out "heard/$id-new-$voice.wav" "$text"
  done
done < .github/scripts/gigaedge-acoustic/loudness.txt
[ "$(ls heard/*.wav | wc -l)" -eq $((n * 3)) ]
