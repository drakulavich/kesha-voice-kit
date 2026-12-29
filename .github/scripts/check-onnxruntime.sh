#!/usr/bin/env bash
# ort links any ONNX Runtime without a word, and Microsoft's own builds send telemetry, so read both from the engine (#1909).
set -euo pipefail

engine=${1:?usage: check-onnxruntime.sh <engine>}
build=$(grep -aoE 'ORT Build Info: git-branch=[^,]+' "$engine" | sort -u) || {
  echo "the engine names no ONNX Runtime build" >&2
  exit 1
}
echo "$build"
# macOS keeps the ONNX Runtime that ort downloads: the AMX defect of 1.31 is x86 only.
if [ "${RUNNER_OS:-Linux}" != macOS ] && [[ "$build" != *git-branch=rel-1.32.* ]]; then
  echo "the engine needs ONNX Runtime 1.32: did rust/ci/onnxruntime.py run before the build?" >&2
  exit 1
fi
if grep -aoE 'ORT_DISABLE_TELEMETRY|[a-z.]*data\.microsoft\.com' "$engine" | sort -u | grep .; then
  echo "the engine holds ONNX Runtime's telemetry upload" >&2
  exit 1
fi
