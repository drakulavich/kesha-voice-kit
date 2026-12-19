#!/usr/bin/env bash
set -euo pipefail
mkdir -p test-results
bun run test:unit --randomize
bun run test:integration
