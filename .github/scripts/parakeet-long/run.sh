#!/usr/bin/env bash
# Long files without VAD: the engine of this commit (int8 Parakeet) against 2.10.0 (fp32).
set -euo pipefail
sudo apt-get update -q && sudo apt-get install -y -q ffmpeg time
(cd rust && cargo build --release --no-default-features --features portable)
work=$RUNNER_TEMP/long; mkdir -p "$work/old"
gh release download v2.10.0 -R drakulavich/kesha-voice-kit -p kesha-engine-linux-x64 -D "$work/old"
chmod +x "$work/old/kesha-engine-linux-x64"
engine() { if [ "$1" = int8 ]; then echo rust/target/release/kesha-engine; else echo "$work/old/kesha-engine-linux-x64"; fi; }
for f in tests/fixtures/benchmark/*.ogg; do echo "file '$PWD/$f'"; done > "$work/once.txt"
for _ in $(seq 20); do cat "$work/once.txt"; done > "$work/list.txt"
for s in 390 410 900 1500; do ffmpeg -v error -y -f concat -safe 0 -i "$work/list.txt" -t "$s" -ac 1 -ar 16000 "$work/$s.wav"; done
for e in int8 fp32; do KESHA_CACHE_DIR="$work/cache-$e" "$(engine $e)" install; done
for s in 390 410 900 1500; do
  for e in int8 fp32; do
    code=0
    KESHA_CACHE_DIR="$work/cache-$e" /usr/bin/time -f 'peak %M KB, %e s' "$(engine $e)" transcribe "$work/$s.wav" > out.txt 2> err.txt || code=$?
    echo "RESULT $e $s s: exit $code, $(wc -w < out.txt) words, $(tail -1 err.txt)"
    grep -iE 'error|fail|warn|hint' err.txt | cut -c1-400 | head -6 || true
  done
done
