"""Mixed Russian-English sets as 16 kHz mono WAV files, and mixed.json that lists them."""
import json
import subprocess
import sys
from pathlib import Path

import onnx_asr
import pyarrow.parquet as pq
import soundfile as sf

root = Path(sys.argv[1])
bench = root / "ru-it-stt-eval"
RATE = 16000
LONGEST = 28.0
items = []


def convert(source: Path, target: Path) -> None:
    target.parent.mkdir(exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", source, "-ac", "1", "-ar", str(RATE), "-c:a", "pcm_s16le", target], check=True)


def add(set_name: str, item_id: str, audio: bytes, ref: str) -> None:
    raw = root / "source"
    raw.write_bytes(audio)
    target = root / set_name / f"{item_id}.wav"
    convert(raw, target)
    items.append({"set": set_name, "id": item_id, "path": str(target), "ref": ref})


# One segmentation for every model: Silero speech spans, joined in order while the piece stays within LONGEST seconds.
vad = onnx_asr.load_vad("silero-vad", root / "silero")
for stem in ("podlodka-454", "devzen-549"):
    for chunk in json.loads((bench / f"data/chunks/{stem}.json").read_text()):
        source = bench / f"data/audio/chunks/{stem}/chunk-{chunk['index']:02d}.mp3"
        items.append({"set": f"{stem}-whole", "id": f"{chunk['index']:02d}", "path": str(source), "ref": "", "chunk": chunk["index"], "start": chunk["start"]})
        whole = root / stem / f"{chunk['index']:02d}.wav"
        convert(source, whole)
        audio, _ = sf.read(whole, dtype="float32")
        pieces: list[list[float]] = []
        for start, end in vad.segment(audio, sample_rate=RATE, max_speech_duration_s=LONGEST):
            if pieces and end - pieces[-1][0] <= LONGEST:
                pieces[-1][1] = end
            else:
                pieces.append([start, end])
        for start, end in pieces:
            path = root / stem / f"{chunk['index']:02d}-{start:06.2f}.wav"
            sf.write(path, audio[int(start * RATE) : int(end * RATE)], RATE, subtype="PCM_16")
            items.append({"set": stem, "id": path.stem, "path": str(path), "ref": "", "chunk": chunk["index"], "start": chunk["start"] + start})

for split in ("train", "test"):
    for i, row in enumerate(pq.read_table(root / f"podlodka-{split}.parquet").to_pylist()):
        add("podlodka-clips", f"{split}-{i}", row["audio"]["bytes"], row["transcription"])
for i, row in enumerate(pq.read_table(root / "cs-fleurs.parquet").to_pylist()):
    if row["language_pair"] == "rus-eng":
        add("cs-fleurs", f"{i}-{row['id']}", row["audio"]["bytes"], row["text_tagged"])

(root / "mixed.json").write_text(json.dumps(items, ensure_ascii=False))
for name in dict.fromkeys(i["set"] for i in items):
    seconds = [sf.info(i["path"]).duration for i in items if i["set"] == name]
    print(f"{name}: {len(seconds)} clips, {sum(seconds) / 60:.1f} minutes, longest {max(seconds):.1f} s")
