#!/usr/bin/env bash
# The waveforms against the reference, then speed and peak memory, each thread count in fresh processes.
set -euo pipefail
ext=""; [ "$RUNNER_OS" = Windows ] && ext=.exe
export CARGO_PROFILE_RELEASE_LTO=off
cargo build --manifest-path rust/Cargo.toml --release --example gigaedge_measure --target-dir rust/target
measure="rust/target/release/examples/gigaedge_measure$ext"
{
  echo "### $RUNNER_OS"
  for level in basic all; do
    echo "#### optimisation level $level"
    GIGAEDGE_LEVEL=$level "$measure" compare "$GIGAEDGE_MODEL_DIR" rust/measure-ref
  done
  echo '```'
  for threads in 1 2 4 0; do
    for run in 1 2 3; do
      for level in basic all; do
        echo "threads $threads level $level: $(GIGAEDGE_LEVEL=$level GIGAEDGE_THREADS=$threads "$measure" speed "$GIGAEDGE_MODEL_DIR")"
      done
    done
  done
  echo '```'
} | tee -a "$GITHUB_STEP_SUMMARY"
