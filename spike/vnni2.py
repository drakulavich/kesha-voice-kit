import collections, glob, json, os, statistics, subprocess, sys, time
import numpy as np, onnxruntime as ort, onnx_asr
cpuinfo = open("/proc/cpuinfo").read()
flags = set(next(l for l in cpuinfo.splitlines() if l.startswith("flags")).split())
cpu = next(l for l in cpuinfo.splitlines() if l.startswith("model name")).split(":")[1].strip()
V = ort.__version__
print(f"## ORT {V} | {cpu} | vnni={'avx512_vnni' in flags} amx={'amx_int8' in flags}")
raw = subprocess.run(["ffmpeg", "-v", "error", "-stream_loop", "-1", "-i", "wav/01-poverkhnost-luny.wav", "-t", "10", "-f", "f32le", "-"], check=True, capture_output=True).stdout
a = np.frombuffer(raw, np.float32)[None]
pre = ort.InferenceSession("m/u8/nemo128.onnx", providers=["CPUExecutionProvider"])
x = pre.run(None, dict(zip([i.name for i in pre.get_inputs()], [a, np.array([a.shape[1]], np.int64)])))
texts = {}
for k in ("u8", "s8", "sym"):
    o = ort.SessionOptions(); o.enable_profiling = True; o.profile_file_prefix = f"prof-{k}"
    s = ort.InferenceSession(f"m/{k}/encoder-model.onnx", o, providers=["CPUExecutionProvider"])
    feed = dict(zip([i.name for i in s.get_inputs()], x))
    s.run(None, feed); t = []
    for _ in range(10):
        b = time.perf_counter(); s.run(None, feed); t.append(time.perf_counter() - b)
    ops = collections.Counter()
    for e in json.load(open(s.end_profiling())):
        if e.get("cat") == "Node": ops[e["args"].get("op_name")] += e["dur"] / 11000
    print(f"{V} {k}: median {statistics.median(t)*1000:.0f} ms, min {min(t)*1000:.0f} | " + ", ".join(f"{n} {d:.0f}" for n, d in ops.most_common(6)))
    del s
    m = onnx_asr.load_model("nemo-parakeet-tdt-0.6b-v3", f"m/{k}", providers=["CPUExecutionProvider"])
    texts[k] = {os.path.basename(w): m.recognize(w) for w in sorted(glob.glob("wav/*.wav"))}
    del m
json.dump(texts, open(f"texts-{V}.json", "w"), ensure_ascii=False)
if os.path.exists("texts-1.31.1.json"):
    base = json.load(open("texts-1.31.1.json"))["u8"]
    for v in ("1.31.1", "1.24.4"):
        if not os.path.exists(f"texts-{v}.json"): continue
        for k, d in json.load(open(f"texts-{v}.json")).items():
            diff = [w for w in base if d[w] != base[w]]
            print(f"TEXT {v} {k}: {len(base)-len(diff)}/{len(base)} same as 1.31.1 u8, empty {sum(not d[w].strip() for w in d)}")
            for w in diff[:4]: print(f"   {w}\n     base: {base[w]}\n     this: {d[w]}")
