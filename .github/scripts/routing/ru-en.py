import json
import random
import re
import sys
from pathlib import Path

import onnx_asr
import soundfile as sf

root = Path(sys.argv[1])
model = onnx_asr.load_model("gigaam-multilingual-v2-e2e-rnnt", root / "gigaam", quantization="int8", providers=["CPUExecutionProvider"])


def words(text):
    return re.sub(r"[\W_]+", " ", text.lower().replace("ё", "е")).split()


def errors(ref, hyp):
    row = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        prev, row[0] = row[0], i
        for j, h in enumerate(hyp, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (r != h))
    return row[-1]


wavs = {p.name: p for p in (root / "ru_ru").rglob("*.wav")}
rows = []
for line in (root / "ru_ru" / "test.tsv").read_text().strip().split("\n"):
    _, name, ref = line.split("\t")[:3]
    audio, rate = sf.read(wavs[name], dtype="float32")
    row = {"id": name, "n": len(words(ref))}
    for language in ("auto", "ru", "ru-en"):
        row[language] = errors(words(ref), words(model.recognize(audio, sample_rate=rate, language=language)))
    rows.append(row)
total = sum(r["n"] for r in rows)
print(len(rows), "clips", total, "words", {k: f"{sum(r[k] for r in rows) / total:.2%}" for k in ("auto", "ru", "ru-en")})
random.seed(1)
draws = sorted((lambda s: 1 - sum(r["ru-en"] for r in s) / sum(r["auto"] for r in s))(random.choices(rows, k=len(rows))) for _ in range(2000))
print(f"ru-en against auto, fewer errors, 95%: [{draws[50]:.1%}, {draws[1949]:.1%}]")
