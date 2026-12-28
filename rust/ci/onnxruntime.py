#!/usr/bin/env python3
"""Fetch the static ONNX Runtime 1.32 for this machine and point cargo at it (#1909).

ort 2.0.0-rc.15 downloads 1.31. Until an ort release brings 1.32, x86_64 Linux and Windows link the build of
ort's author, https://github.com/pykeio/ort-artifacts/actions/runs/52262019730. macOS keeps the one from ort.
"""

import hashlib
import lzma
import platform
import re
import shutil
import tarfile
import time
import urllib.error
import urllib.request
from pathlib import Path

URL = "https://huggingface.co/drakulavich/onnxruntime-1.32.0-static/resolve/3a818f3e107d0f0c4e6c091af46f4bb6abd90304"
BUILDS = {
    "Linux": ("x86_64-unknown-linux-gnu", "d00acf49c7ed896b97afce9e76d1e0d6f0414c121f74e3a16158045d8f336f6a"),
    "Windows": ("x86_64-pc-windows-msvc", "2c7a29164fd38f469c27a8c64371fddc44e349cadab313c0f6dc731b5c4db881"),
}
ATTEMPTS = 5


def download(url: str) -> bytes:
    for attempt in range(1, ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return response.read()
        except OSError as error:
            wait = 5 * attempt
            if isinstance(error, urllib.error.HTTPError):
                if error.code < 500 and error.code != 429:
                    raise
                # Hugging Face answers a 429 with `RateLimit: "resolvers";r=0;t=<seconds>`, at most five minutes.
                limit = re.search(r"\bt=(\d+)", error.headers.get("RateLimit", ""))
                wait = min(int(limit[1]) + 1, 301) if limit else wait
            if attempt == ATTEMPTS:
                raise
            print(f"{error}; attempt {attempt} of {ATTEMPTS}, next in {wait} s", flush=True)
            time.sleep(wait)
    raise AssertionError("unreachable")


def main() -> None:
    build = BUILDS.get(platform.system())
    if build is None or platform.machine().lower() not in ("x86_64", "amd64"):
        print("this machine links the ONNX Runtime that ort downloads")
        return
    target, sha256 = build
    cargo = Path(__file__).resolve().parents[2] / ".cargo"
    lib = cargo / "onnxruntime" / sha256[:12]
    if not lib.exists():
        archive = cargo / "onnxruntime" / f"{target}.tar.lzma2"
        if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != sha256:
            content = download(f"{URL}/{archive.name}")
            actual = hashlib.sha256(content).hexdigest()
            if actual != sha256:
                raise SystemExit(f"sha256 mismatch for {archive.name}: pinned {sha256}, got {actual}")
            archive.parent.mkdir(parents=True, exist_ok=True)
            archive.write_bytes(content)
        partial = lib.with_suffix(".partial")
        shutil.rmtree(partial, ignore_errors=True)
        filters = [{"id": lzma.FILTER_LZMA2, "dict_size": 1 << 26}]
        with lzma.open(archive, format=lzma.FORMAT_RAW, filters=filters) as raw, tarfile.open(fileobj=raw, mode="r|") as tar:
            tar.extractall(partial, filter="data")
        partial.rename(lib)
    # Repository root, not rust/: cargo reads the config from its working directory up, and some callers pass --manifest-path.
    (cargo / "config.toml").write_text(f"[env]\nORT_LIB_PATH = '{lib.as_posix()}'\n", encoding="utf-8")
    print(f"ORT_LIB_PATH = {lib}")


if __name__ == "__main__":
    main()
