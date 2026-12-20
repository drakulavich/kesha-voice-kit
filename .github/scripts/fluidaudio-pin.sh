#!/usr/bin/env bash
# Prints `rev=<commit>`, the fluidaudio-rs pin: it alone decides which CoreML models the Engine downloads.
set -euo pipefail

rev=$(grep -oE 'fluidaudio-rs\?rev=[0-9a-f]{40}' rust/Cargo.lock | cut -d= -f2) || true
[[ "$rev" =~ ^[0-9a-f]{40}$ ]] || { echo "expected one fluidaudio-rs pin in rust/Cargo.lock, got: ${rev:-none}" >&2; exit 1; }
echo "rev=$rev"
