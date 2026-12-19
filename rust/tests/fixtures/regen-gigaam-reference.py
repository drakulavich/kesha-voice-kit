#!/usr/bin/env python3
"""Regenerate gigaam-reference.json: the token ids onnx-asr gives for the GigaAM reference clips.

    python3 -m venv /tmp/gigaam-reference
    /tmp/gigaam-reference/bin/pip install "onnx-asr[cpu]==0.13.0" onnxruntime==1.31.1 soundfile
    rust/ci/download-gigaam.sh /tmp/gigaam-reference/data
    /tmp/gigaam-reference/bin/python rust/tests/fixtures/regen-gigaam-reference.py /tmp/gigaam-reference/data

A second argument writes the result elsewhere instead.

The int8 model has near ties that rounding decides: on 26 of 120 FLEURS clips onnx-asr itself gives other ids at
another optimization level or with features moved by 0.01. Such a clip cannot be a reference, so this script refuses it.
"""

import json
import pathlib
import sys
from importlib.metadata import version

import numpy as np
import onnx_asr
import onnxruntime as rt
import soundfile as sf

# The revisions download-gigaam.sh pins.
MODEL_REVISION = "0e92fa547f4432217d92cbe3540dd909b8a7f98b"
FLEURS_REVISION = "70bb2e84b976b7e960aa89f1c648e09c59f894dd"

CLIPS = [
    ("ru_ru/10008070632189747443.wav", "auto"),
    ("ru_ru/10042408394614123272.wav", "ru"),
    ("ru_ru/10128565049419377161.wav", "ru-en"),
    ("en_us/10197164397713068203.wav", "auto"),
    ("en_us/10471564175308895403.wav", "en"),
    ("kk_kz/10061467512061153556.wav", "auto"),
    ("kk_kz/10037546300559313240.wav", "kk"),
]

data = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else pathlib.Path(__file__).with_name("gigaam-reference.json")


def recognize(level: rt.GraphOptimizationLevel, noise: float = 0.0) -> list[dict]:
    options = rt.SessionOptions()
    options.graph_optimization_level = level
    asr = onnx_asr.load_model(
        "gigaam-multilingual-v2-e2e-rnnt",
        data / "model",
        quantization="int8",
        sess_options=options,
        providers=["CPUExecutionProvider"],
    ).asr
    rows = []
    for file, language in CLIPS:
        audio, rate = sf.read(data / "clips" / file, dtype="float32")
        assert rate == 16_000, f"{file}: {rate} Hz"
        features, lengths = asr._preprocessor(audio[None], np.array([len(audio)], dtype=np.int64))
        features += np.random.default_rng(1).uniform(-noise, noise, features.shape).astype(np.float32)
        ids, *_ = next(asr._decoding(*asr._encode(features, lengths, language=language)))
        text = "".join(asr._vocab[i] for i in ids).strip()
        rows.append({"file": file, "language": language, "text": text, "ids": list(ids)})
    return rows


LEVELS = rt.GraphOptimizationLevel
rows = recognize(LEVELS.ORT_ENABLE_ALL)
for other in (
    recognize(LEVELS.ORT_ENABLE_BASIC),
    recognize(LEVELS.ORT_DISABLE_ALL),
    recognize(LEVELS.ORT_ENABLE_ALL, noise=0.01),
):
    tied = [row["file"] for row, again in zip(rows, other, strict=True) if row != again]
    if tied:
        sys.exit(f"near ties, pick other clips: {tied}")

head = {
    "model": f"istupakov/gigaam-multilingual-v2-onnx@{MODEL_REVISION}",
    "onnxAsr": version("onnx-asr"),
    "onnxruntime": version("onnxruntime"),
    "fleurs": f"google/fleurs@{FLEURS_REVISION}",
}
fields = [f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in head.items()]
clips = ",\n".join(f"    {json.dumps(row, ensure_ascii=False)}" for row in rows)
out.write_text("{\n" + ",\n".join(fields) + f',\n  "clips": [\n{clips}\n  ]\n}}\n', encoding="utf-8", newline="\n")
