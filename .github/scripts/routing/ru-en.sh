#!/usr/bin/env bash
# GigaAM int8 on FLEURS ru_ru, once with "auto" and once with "ru-en" (#1762).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root="$RUNNER_TEMP/ru-en"
mkdir -p "$root/ru_ru"
python3 -m venv "$root/venv"
"$root/venv/bin/python" -m pip install -q "onnx-asr[cpu,hub]==0.13.0" onnxruntime==1.31.1 huggingface-hub soundfile
"$root/venv/bin/hf" download istupakov/gigaam-multilingual-v2-onnx --revision 0e92fa547f4432217d92cbe3540dd909b8a7f98b --include '*int8*' --include '*.txt' --include config.json --local-dir "$root/gigaam"
url=https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/ru_ru
curl -fsSL --retry 5 -o "$root/ru_ru/test.tsv" "$url/test.tsv"
curl -fsSL --retry 5 -o "$root/test.tar.gz" "$url/audio/test.tar.gz"
tar -xzf "$root/test.tar.gz" -C "$root/ru_ru"
"$root/venv/bin/python" "$here/ru-en.py" "$root"
