"""Which stage of the engine leaves onnx-asr, and how close the deciding logits are."""
import json
import pathlib
import sys

import numpy as np
import onnx_asr
import onnxruntime as rt
import soundfile as sf

data, dump = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
clips = json.loads(pathlib.Path("generated.json").read_text(encoding="utf-8"))["clips"]
LEVELS = rt.GraphOptimizationLevel


def load(threads=0, level=LEVELS.ORT_ENABLE_ALL):
    options = rt.SessionOptions()
    options.intra_op_num_threads = threads
    options.graph_optimization_level = level
    return onnx_asr.load_model("gigaam-multilingual-v2-e2e-rnnt", data / "model", quantization="int8", sess_options=options, providers=["CPUExecutionProvider"]).asr


def features(asr, clip):
    audio, _ = sf.read(data / "clips" / clip["file"], dtype="float32")
    return asr._preprocessor(audio[None], np.array([len(audio)], dtype=np.int64))


def decode(asr, encoded, lengths):
    ids, *_ = next(asr._decoding(encoded, lengths))
    return list(ids)


def first_choice(asr, encoded):
    state = asr._create_state()
    for t in range(encoded.shape[1]):
        logits, _, _ = asr._decode([], state, encoded[0][t])
        if logits.argmax() != asr._blank_idx:
            top = np.argsort(-logits)[:3]
            return t, [(int(i), asr._vocab[int(i)], round(float(logits[i]), 4)) for i in top]


print("== onnxruntime", rt.__version__)
asr = load()
for n, clip in enumerate(clips):
    f, lens = features(asr, clip)
    enc, enc_len = asr._encode(f, lens, language=clip["language"])
    ef = np.fromfile(dump / f"{n}-features.f32", dtype=np.float32).reshape(f.shape)
    ee = np.fromfile(dump / f"{n}-encoded.f32", dtype=np.float32).reshape(1, 1024, -1).transpose(0, 2, 1)
    cross, _ = asr._encode(ef, lens, language=clip["language"])
    print(clip["file"], clip["language"], "features", f.shape, int(lens[0]), "encoded", enc.shape, int(enc_len[0]))
    print("  max |diff|: features", np.abs(ef - f).max(), "encoded", np.abs(ee - enc).max(), "of", np.abs(enc).max(), "| engine's features encoded here", np.abs(cross - enc).max())
    print("  ids equal: reference", decode(asr, enc, enc_len) == clip["ids"], "| engine's encoded decoded here", decode(asr, ee, enc_len) == clip["ids"], "| engine's features encoded here", decode(asr, cross, enc_len) == clip["ids"])
    print("  first token, reference:", first_choice(asr, enc))
    print("  first token, engine   :", first_choice(asr, ee))
for name, options in {"1 thread": {"threads": 1}, "2 threads": {"threads": 2}, "extended": {"level": LEVELS.ORT_ENABLE_EXTENDED}, "basic": {"level": LEVELS.ORT_ENABLE_BASIC}, "no optimization": {"level": LEVELS.ORT_DISABLE_ALL}}.items():
    asr = load(**options)
    same = []
    for clip in clips:
        f, lens = features(asr, clip)
        enc, enc_len = asr._encode(f, lens, language=clip["language"])
        same.append(decode(asr, enc, enc_len) == clip["ids"])
        if clip["language"] == "en":
            print("  first token with", name, first_choice(asr, enc))
    print(name, "same ids as the reference:", same)
