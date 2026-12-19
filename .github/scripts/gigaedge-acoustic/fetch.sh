#!/usr/bin/env bash
# The model files of drakulavich/gigaedge-tts-ru at a pinned revision, refused on any SHA-256 mismatch.
set -euo pipefail
base=https://huggingface.co/drakulavich/gigaedge-tts-ru/resolve/0b6d567ae88685474b1cac4e4b25c5706f50d8c4
sums="$RUNNER_TEMP/SHA256SUMS"
tr -d '\r' < .github/scripts/gigaedge-acoustic/SHA256SUMS > "$sums"
mkdir -p "$GIGAEDGE_MODEL_DIR/models" "$GIGAEDGE_MODEL_DIR/text/ru"
cd "$GIGAEDGE_MODEL_DIR"
awk '{print $2}' "$sums" | xargs -P 4 -I{} curl -fsSL --retry 5 --retry-all-errors -o {} "$base/{}"
if command -v sha256sum > /dev/null; then sha256sum -c "$sums"; else shasum -a 256 -c "$sums"; fi
