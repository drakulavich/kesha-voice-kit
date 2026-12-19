#!/usr/bin/env bash
# Stage GigaAM and the VAD model it needs in <cache_dir>, where the Engine looks for them.
# A failed or wrong download stages nothing, so rust/tests/gigaam_e2e.rs fails on it.
set -euo pipefail

CACHE="${1:?usage: download-gigaam.sh <cache_dir>}"
URL=https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f

bash "$(dirname "${BASH_SOURCE[0]}")/download-vad.sh" "$CACHE"
mkdir -p "$CACHE/models"
part="$CACHE/models/gigaam.part"
rm -rf "$part"
mkdir "$part"
(
  cd "$part"
  for file in gigaam_v4.onnx multilingual_v2_rnnt_{encoder,e2e_decoder,e2e_joint}.int8.onnx multilingual_v2_rnnt_e2e_vocab.txt; do
    curl -fsSL --retry 3 -O "$URL/$file"
  done
  sha256sum -c <<'SHA256'
0196a5ba14af53db9ed37b8647d2c8f10ecdedaf643c758e30fbd9f1fa84b56f  gigaam_v4.onnx
587d8ef7ff9932d5054aefaf3f5d572cc3ca9b0a52b32c0e180894f6c914a73e  multilingual_v2_rnnt_encoder.int8.onnx
bab697d6896760c718170934b1ab1ff607457041e52730691042b89270b8e122  multilingual_v2_rnnt_e2e_decoder.int8.onnx
67cbbafbd22625012f25bce351add925f62cff7bfb7b73238676a5a57374cd92  multilingual_v2_rnnt_e2e_joint.int8.onnx
0d6873073f5ba056dcd2ecd57654f27ff84c2474c7b399b6d39a9dfecdf533f1  multilingual_v2_rnnt_e2e_vocab.txt
SHA256
)
mv "$part" "$CACHE/models/gigaam-multilingual-v2"
