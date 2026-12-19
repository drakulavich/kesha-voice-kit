#!/usr/bin/env bash
set -euo pipefail
ext=""; [ "$RUNNER_OS" = Windows ] && ext=.exe
{
  echo "### $RUNNER_OS $ENGINE_FEATURES"
  echo '```'
  for name in before after; do
    "engines/$name$ext" describe > /dev/null
    echo "size_$name $(wc -c < "engines/$name$ext")"
  done
  for run in 1 2 3; do KESHA_GIGAEDGE_SPIKE="$GIGAEDGE_TEXT_DIR" "engines/after$ext"; done
  echo '```'
} | tee -a "$GITHUB_STEP_SUMMARY"
