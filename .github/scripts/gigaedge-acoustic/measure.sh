#!/usr/bin/env bash
# The waveforms against the reference, then speed and peak memory, in fresh processes.
set -euo pipefail
ext=""; [ "$RUNNER_OS" = Windows ] && ext=.exe
export CARGO_PROFILE_RELEASE_LTO=off
cargo build --manifest-path rust/Cargo.toml --release --example gigaedge_measure --target-dir rust/target
measure="rust/target/release/examples/gigaedge_measure$ext"
{
  echo "### $RUNNER_OS"
  "$measure" compare "$GIGAEDGE_MODEL_DIR" rust/measure-ref
  echo '```'
  for run in 1 2 3 4 5; do echo "threads 2: $("$measure" speed "$GIGAEDGE_MODEL_DIR")"; done
  echo '```'
} | tee -a "$GITHUB_STEP_SUMMARY"
