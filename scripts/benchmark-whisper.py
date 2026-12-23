"""Resident Whisper for scripts/benchmark.ts (#1830): loads large-v3-turbo once, then one path per stdin line.

Run by the Python of the installed `mlx_whisper` or `whisper` tool: benchmark-whisper.py mlx|openai [version]
Answers each line with one JSON line: {"text"} or {"error"}.
"""

import json
import sys
from importlib.metadata import version

if sys.argv[2:] == ["version"]:
    package = {"mlx": "mlx-whisper", "openai": "openai-whisper"}[sys.argv[1]]
    print(f"{package} v{version(package)}")
    sys.exit()

if sys.argv[1] == "mlx":
    import mlx_whisper

    def run(path):
        return mlx_whisper.transcribe(path, path_or_hf_repo="mlx-community/whisper-large-v3-turbo")["text"]

else:
    import whisper

    model = whisper.load_model("turbo", device="cpu")

    def run(path):
        return model.transcribe(path, fp16=False)["text"]

for line in sys.stdin:
    try:
        result = {"text": run(line.rstrip("\n"))}
    except Exception as e:
        result = {"error": repr(e)}
    print("@@" + json.dumps(result, ensure_ascii=False), flush=True)
