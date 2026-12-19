#!/usr/bin/env bash
set -euo pipefail
bun .github/scripts/engine-compare/report.ts results | tee -a "$GITHUB_STEP_SUMMARY"
