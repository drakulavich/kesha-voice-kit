#!/usr/bin/env bash
set -euo pipefail
mkdir -p m/u8 m/mix
curl -fsSL --retry 5 --retry-all-errors -o m/u8/encoder-model.onnx https://huggingface.co/drakulavich/parakeet-tdt-0.6b-ultra-onnx/resolve/main/encoder-model.int8.onnx
python3 -m venv v; v/bin/pip -q install onnx==1.23.2 onnxruntime==1.31.1; v/bin/python spike/models.py
echo "OPT cpu $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2) flags $(grep -m1 '^flags' /proc/cpuinfo | grep -oE 'avx512_vnni|avx_vnni|amx_int8' | sort -u | tr '\n' ' ')"
for k in u8 mix; do for m in plain block4 denormal plain; do v/bin/python spike/opts.py $m m/$k/encoder-model.onnx $k; done; done
v/bin/python spike/opts.py save m/mix/encoder-model.onnx mix || echo "OPT save failed"
for i in 1 2; do v/bin/python spike/opts.py saved m/mix/encoder-model.onnx mix || echo "OPT saved failed"; done; ls -la m/mix | sed 's/^/OPT /'
v/bin/pip -q install onnxruntime==1.32.0
for k in u8 mix; do for m in plain plain; do v/bin/python spike/opts.py $m m/$k/encoder-model.onnx $k; done; done
