"""ties: how often the ids move between the engine and onnx-asr, and between onnx-asr and itself.
long: word errors, words and peak memory of one pass by its length."""
import json
import pathlib
import re
import subprocess
import sys

import numpy as np
import onnx_asr
import onnxruntime as rt
import soundfile as sf

kind, step = sys.argv[1:3]
study, model_dir = pathlib.Path(".study"), pathlib.Path(".gigaam/model")
LENGTHS = [15, 25, 30, 45, 60, 90, 120, 180, 300]


def load(level=rt.GraphOptimizationLevel.ORT_ENABLE_ALL):
    options = rt.SessionOptions()
    options.graph_optimization_level = level
    return onnx_asr.load_model("gigaam-multilingual-v2-e2e-rnnt", model_dir, quantization="int8", sess_options=options, providers=["CPUExecutionProvider"]).asr


def ids_of(asr, audio, noise=0.0):
    features, lens = asr._preprocessor(audio[None], np.array([len(audio)], dtype=np.int64))
    if noise:
        features = features + np.random.default_rng(1).uniform(-noise, noise, features.shape).astype(np.float32)
    ids, *_ = next(asr._decoding(*asr._encode(features, lens, language="auto")))
    return list(ids)


def words(text):
    return re.sub(r"[\W_]+", " ", text.lower().replace("ё", "е")).split()


def errors(ref, hyp):
    row = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        prev, row[0] = row[0], i
        for j, h in enumerate(hyp, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (r != h))
    return row[-1]


def listing():
    if kind == "ties":
        files = []
        for lang in ("ru_ru", "en_us", "kk_kz"):
            files += [f"{lang}/{p.name}" for p in sorted((study / lang).glob("*.wav"))[:40]]
        (study / "list.txt").write_text("\n".join(files), encoding="utf-8")
        return
    refs = {}
    for line in (study / "ru_ru/test.tsv").read_text(encoding="utf-8").strip().split("\n"):
        _, name, ref = line.split("\t")[:3]
        refs[name] = ref
    clips, total = [], 0
    for p in sorted((study / "ru_ru").glob("*.wav")):
        if p.name in refs and total < 900 * 16000:
            audio, _ = sf.read(p, dtype="float32")
            clips.append((np.concatenate([audio, np.zeros(4800, np.float32)]), refs[p.name]))
            total += len(clips[-1][0])
    made = []
    for length in LENGTHS:
        group, size = [], 0
        groups = []
        for clip in clips:
            if group and size + len(clip[0]) > length * 16000:
                groups.append(group)
                group, size = [], 0
            group.append(clip)
            size += len(clip[0])
        groups.append(group)
        for n, group in enumerate(groups):
            name = f"long-{length}-{n}.wav"
            audio = np.concatenate([a for a, _ in group])
            sf.write(study / name, audio, 16000, subtype="FLOAT")
            made.append({"file": name, "length": length, "seconds": len(audio) / 16000, "ref": " ".join(r for _, r in group)})
    (study / "long.json").write_text(json.dumps(made, ensure_ascii=False), encoding="utf-8")
    (study / "list.txt").write_text("\n".join(m["file"] for m in made), encoding="utf-8")


def engine_rows():
    return {r["file"]: r for r in map(json.loads, (study / "engine.jsonl").read_text(encoding="utf-8").strip().split("\n"))}


def ties():
    engine = engine_rows()
    levels = rt.GraphOptimizationLevel
    audio = {f: sf.read(study / f, dtype="float32")[0] for f in engine}
    same_audio = sum(len(a) == engine[f]["samples"] and abs(float(np.sum(a.astype(np.float64) ** 2)) - engine[f]["energy"]) < 1e-9 * max(1, engine[f]["energy"]) for f, a in audio.items())
    print("the engine reads the same samples:", same_audio, "of", len(audio))
    runs = {"engine": {f: r["ids"] for f, r in engine.items()}}
    asr = load()
    runs["onnx-asr"] = {f: ids_of(asr, a) for f, a in audio.items()}
    runs["onnx-asr, features +-0.01"] = {f: ids_of(asr, a, 0.01) for f, a in audio.items()}
    for name, level in (("onnx-asr, basic", levels.ORT_ENABLE_BASIC), ("onnx-asr, unoptimized", levels.ORT_DISABLE_ALL)):
        asr = load(level)
        runs[name] = {f: ids_of(asr, a) for f, a in audio.items()}
    for name, run in runs.items():
        print(name, "differs from onnx-asr on", {lang: sum(run[f] != runs["onnx-asr"][f] for f in run if f.startswith(lang)) for lang in ("ru_ru", "en_us", "kk_kz")}, "of 40 each")
    pathlib.Path("ties.result.json").write_text(json.dumps(runs), encoding="utf-8")


def long():
    engine = engine_rows()
    made = json.loads((study / "long.json").read_text(encoding="utf-8"))
    vocab = [line.rsplit(" ", 1)[0].replace("\u2581", " ") for line in (model_dir / "multilingual_v2_rnnt_e2e_vocab.txt").read_text(encoding="utf-8").strip("\n").split("\n")]
    text = lambda ids: "".join(vocab[i] for i in ids)
    result = []
    for length in LENGTHS:
        rows = [m for m in made if m["length"] == length]
        worker = subprocess.run([sys.executable, __file__, "worker", str(length)], capture_output=True, text=True, encoding="utf-8")
        python = json.loads(worker.stdout.strip().split("\n")[-1]) if worker.returncode == 0 else None
        n = sum(len(words(m["ref"])) for m in rows)
        wer = lambda ids: sum(errors(words(m["ref"]), words(text(ids[m["file"]]))) for m in rows) / n
        said = lambda ids: sum(len(words(text(ids[m["file"]]))) for m in rows)
        mine = {m["file"]: engine[m["file"]]["ids"] for m in rows}
        row = {"length": length, "passes": len(rows), "longest": round(max(m["seconds"] for m in rows), 1), "refWords": n,
               "engineWords": said(mine), "engineWer": round(wer(mine), 4), "engineSeconds": round(sum(engine[m["file"]]["seconds"] for m in rows), 1)}
        if python:
            row |= {"onnxAsrWords": said(python["ids"]), "onnxAsrWer": round(wer(python["ids"]), 4), "onnxAsrPeakMb": python["peakKb"] // 1024}
        else:
            row["onnxAsr"] = f"exit {worker.returncode}: {worker.stderr[-200:]}"
        print(row, flush=True)
        result.append(row)
    pathlib.Path("long.result.json").write_text(json.dumps(result), encoding="utf-8")


if kind == "worker":
    import resource

    asr = load()
    files = [m["file"] for m in json.loads((study / "long.json").read_text(encoding="utf-8")) if m["length"] == int(step)]
    ids = {f: ids_of(asr, sf.read(study / f, dtype="float32")[0]) for f in files}
    print(json.dumps({"ids": ids, "peakKb": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}))
elif step == "list":
    listing()
else:
    {"ties": ties, "long": long}[kind]()
