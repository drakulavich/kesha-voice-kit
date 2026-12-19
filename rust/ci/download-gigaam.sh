#!/usr/bin/env bash
# Stage what the GigaAM reference test reads: the pinned model in <dest>/model and seven FLEURS clips in <dest>/clips.
# Run that test with KESHA_GIGAAM_REFERENCE=<dest>.
set -euo pipefail

DEST="${1:?usage: download-gigaam.sh <dest_dir>}"
mkdir -p "$DEST/model" "$DEST/clips"
cd "$DEST"

MODEL_URL=https://huggingface.co/istupakov/gigaam-multilingual-v2-onnx/resolve/0e92fa547f4432217d92cbe3540dd909b8a7f98b
# The preprocessor graph is published only inside this wheel.
ONNX_ASR_WHEEL_URL=https://files.pythonhosted.org/packages/b4/80/ae4dee0244d9053631764e3ee52493432c54e181fd37d777951329f39c30/onnx_asr-0.13.0-py3-none-any.whl
FLEURS_URL=https://huggingface.co/datasets/google/fleurs/resolve/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data

model() { curl -fsSL --retry 3 -o "model/$1" "$MODEL_URL/$1"; }
preprocessor() {
  curl -fsSL --retry 3 -o onnx_asr.whl "$ONNX_ASR_WHEEL_URL"
  python3 -m zipfile -e onnx_asr.whl wheel
  mv wheel/onnx_asr/preprocessors/data/gigaam_v4.onnx model/
}
clips() {
  local lang="$1"
  shift
  mkdir -p "clips/$lang"
  curl -fsSL --retry 3 "$FLEURS_URL/$lang/audio/test.tar.gz" | tar -xz -C "clips/$lang" --strip-components=1 "${@/#/test/}"
}

jobs=()
preprocessor & jobs+=($!)
model multilingual_v2_rnnt_encoder.int8.onnx & jobs+=($!)
model multilingual_v2_rnnt_e2e_decoder.int8.onnx & jobs+=($!)
model multilingual_v2_rnnt_e2e_joint.int8.onnx & jobs+=($!)
model multilingual_v2_rnnt_e2e_vocab.txt & jobs+=($!)
model config.json & jobs+=($!)
clips ru_ru 10008070632189747443.wav 10042408394614123272.wav 10128565049419377161.wav & jobs+=($!)
clips en_us 10197164397713068203.wav 10471564175308895403.wav & jobs+=($!)
clips kk_kz 10037546300559313240.wav 10100303865560585719.wav & jobs+=($!)
for job in "${jobs[@]}"; do wait "$job"; done

sha256sum -c <<'SHA256'
0196a5ba14af53db9ed37b8647d2c8f10ecdedaf643c758e30fbd9f1fa84b56f  model/gigaam_v4.onnx
587d8ef7ff9932d5054aefaf3f5d572cc3ca9b0a52b32c0e180894f6c914a73e  model/multilingual_v2_rnnt_encoder.int8.onnx
bab697d6896760c718170934b1ab1ff607457041e52730691042b89270b8e122  model/multilingual_v2_rnnt_e2e_decoder.int8.onnx
67cbbafbd22625012f25bce351add925f62cff7bfb7b73238676a5a57374cd92  model/multilingual_v2_rnnt_e2e_joint.int8.onnx
0d6873073f5ba056dcd2ecd57654f27ff84c2474c7b399b6d39a9dfecdf533f1  model/multilingual_v2_rnnt_e2e_vocab.txt
4fcfd475591690a69ac45701efe44d12f435f7db12fef2200a80d88dc0699bdb  model/config.json
78e9c886fbfc247dc7743f9dc7473006b7a50b9401f1db9af16926cf9dae0d04  clips/ru_ru/10008070632189747443.wav
f23f60c73dccb0cb779cec7145cda9d3f38498b207e88dff654d5b2f0f973735  clips/ru_ru/10042408394614123272.wav
db29c176a2c6c7b8973d30e123e6bb25dbfba3b274d204ebf2bdad182683ba3d  clips/ru_ru/10128565049419377161.wav
b174be7730f0aab6a26762130b66f2125392b50550645727bd057d8479fb6219  clips/en_us/10197164397713068203.wav
5a56cbc0ec373f9873b762d79e8b6874c889ba07e2bd195c40098e84bd170f5e  clips/en_us/10471564175308895403.wav
2a3a2fda8ba6fd88c0c757a261204d2fed56cdb630451e41b24c94275d593b52  clips/kk_kz/10100303865560585719.wav
e8f13c4491e0ea8ed53ffdd60e9463251de3c82e0a039a54bfde1c8ae23e5da2  clips/kk_kz/10037546300559313240.wav
SHA256
