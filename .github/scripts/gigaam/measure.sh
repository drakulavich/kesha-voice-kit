#!/usr/bin/env bash
set -euo pipefail
lscpu | grep -E 'Model name|^CPU\(s\)'
free -g | head -2
sudo apt-get install -y -q time > /dev/null
cd rust
for seconds in 10 60 300 399; do
  echo "== one pass of $seconds s"
  KESHA_GIGAAM_SECONDS=$seconds /usr/bin/time -f 'peak %M KB, wall %e s' cargo nextest run --no-capture -E 'test(throwaway_one_pass)' || echo "FAILED at $seconds s"
done
