#!/usr/bin/env bash
# tts/model of the pinned ai-sage/GigaEdge-Models revision, refused on any SHA-256 mismatch.
set -euo pipefail
base=https://huggingface.co/ai-sage/GigaEdge-Models/resolve/d73a095e41605a0c943b3058d37b63e62c77fb5f/tts/model
sums="$RUNNER_TEMP/SHA256SUMS"
tr -d '\r' < .github/scripts/gigaedge-acoustic/SHA256SUMS > "$sums"
mkdir -p "$GIGAEDGE_MODEL_DIR/models" "$GIGAEDGE_MODEL_DIR/text/ru"
cd "$GIGAEDGE_MODEL_DIR"
awk '{print $2}' "$sums" | xargs -P 4 -I{} curl -fsSL --retry 5 --retry-all-errors -o {} "$base/{}"
if command -v sha256sum > /dev/null; then sha256sum -c "$sums"; else shasum -a 256 -c "$sums"; fi
