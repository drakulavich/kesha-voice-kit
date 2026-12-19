#!/usr/bin/env bash
set -euo pipefail
export PYTHONUTF8=1
py=.venv/bin/python
[[ -x "$py" ]] || py=.venv/Scripts/python.exe
grep -m1 'model name' /proc/cpuinfo || true
grep -m1 -o 'avx512_vnni' /proc/cpuinfo || echo "no avx512_vnni"
url=https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data
langs=(ru_ru)
[[ "$KIND" == long ]] || langs=(ru_ru en_us kk_kz)
for lang in "${langs[@]}"; do
  mkdir -p ".study/$lang"
  curl -fsSL --retry 3 -o ".study/$lang/test.tsv" "$url/$lang/test.tsv"
  curl -fsSL --retry 3 "$url/$lang/audio/test.tar.gz" | tar -xz -C ".study/$lang" --strip-components=1
done
"$py" .github/scripts/gigaam/study.py "${KIND%-again}" list
(cd rust && cargo nextest run -E 'test(throwaway_study)')
"$py" .github/scripts/gigaam/study.py "${KIND%-again}" compare
