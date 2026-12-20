#!/usr/bin/env bash
set -euo pipefail
legacy=~/.cache/fluidaudio/Models
mkdir -p "$legacy"
mv ~/.cache/kesha/fluidaudio/kokoro* "$legacy/"
ls "$legacy/kokoro-82m-coreml/ANE" "$legacy/kokoro" > /dev/null
