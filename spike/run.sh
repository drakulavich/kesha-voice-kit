#!/usr/bin/env bash
set -euo pipefail
curl -fsSL --retry 5 --retry-all-errors -o enc.onnx https://huggingface.co/drakulavich/parakeet-tdt-0.6b-ultra-onnx/resolve/main/encoder-model.int8.onnx
curl -fsSL --retry 5 --retry-all-errors -o giga.onnx https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_encoder.int8.onnx
python3 -m venv v; v/bin/pip -q install onnx==1.23.2 onnxruntime==1.31.1
grep -m1 'model name' /proc/cpuinfo | sed 's/^/LOAD cpu /'; grep -q avx512_vnni /proc/cpuinfo && echo "LOAD vnni yes" || echo "LOAD vnni no"
for m in file memory patched file memory patched; do v/bin/python spike/load.py $m enc.onnx; done
v/bin/python - <<'PY'
import collections, onnx
g = onnx.load("giga.onnx").graph; d = {t.name: t.data_type for t in g.initializer}
print("LOAD gigaam ops:weight type", collections.Counter((n.op_type, d.get(n.input[1])) for n in g.node if "Integer" in n.op_type))
PY
