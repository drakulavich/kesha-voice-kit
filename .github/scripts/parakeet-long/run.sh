#!/usr/bin/env bash
# Long files without VAD on one released engine: run.sh <version> <seconds>
set -euo pipefail
sudo apt-get update -q && sudo apt-get install -y -q ffmpeg time
work=$RUNNER_TEMP/long; mkdir -p "$work"
gh release download "v$1" -R drakulavich/kesha-voice-kit -p kesha-engine-linux-x64 -D "$work"
engine=$work/kesha-engine-linux-x64; chmod +x "$engine"
for f in tests/fixtures/benchmark/*.ogg; do echo "file '$PWD/$f'"; done > "$work/once.txt"
for _ in $(seq 20); do cat "$work/once.txt"; done > "$work/list.txt"
ffmpeg -v error -y -f concat -safe 0 -i "$work/list.txt" -t "$2" -ac 1 -ar 16000 "$work/a.wav"
export KESHA_CACHE_DIR=$work/cache
"$engine" install
code=0
/usr/bin/time -f 'peak %M KB, %e s' "$engine" transcribe "$work/a.wav" > out.txt 2> err.txt || code=$?
echo "RESULT $1 $2 s: exit $code, $(wc -w < out.txt) words, $(tail -1 err.txt)"
grep -iE 'error|fail|warn|hint' err.txt | cut -c1-300 | head -6 || true
