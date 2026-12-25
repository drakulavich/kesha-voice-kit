"""Shipped u8 encoder vs the same weights shifted to s8 (w-128, zp-128): time and bit equality."""
import glob, os, statistics, subprocess, sys, time
import numpy as np, onnx, onnxruntime as ort
from onnx import numpy_helper, TensorProto

flags = set(next(l for l in open("/proc/cpuinfo") if l.startswith("flags")).split())
cpu = next(l for l in open("/proc/cpuinfo") if l.startswith("model name")).split(":")[1].strip()
print(f"## ORT {ort.__version__} | {cpu} | vnni={'avx512_vnni' in flags} avx_vnni={'avx_vnni' in flags} amx={'amx_int8' in flags} | {os.cpu_count()} cpus")

def shift(src, dst):
    m = onnx.load(src)
    init = {t.name: t for t in m.graph.initializer}
    uses = {}
    for n in m.graph.node:
        for i, name in enumerate(n.input):
            uses.setdefault(name, []).append((n.op_type, i))
    todo, kinds = set(), {}
    for n in m.graph.node:
        if n.op_type in ("MatMulInteger", "ConvInteger") and n.input[1] in init and init[n.input[1]].data_type == TensorProto.UINT8:
            assert len(n.input) > 3 and n.input[3] in init, n.name
            todo |= {n.input[1], n.input[3]}
            kinds[n.op_type] = kinds.get(n.op_type, 0) + 1
    for name in todo:
        assert all(op in ("MatMulInteger", "ConvInteger") and i in (1, 3) for op, i in uses[name]), (name, uses[name])
        a = numpy_helper.to_array(init[name])
        init[name].CopyFrom(numpy_helper.from_array((a ^ 0x80).view(np.int8), name))
    onnx.save(m, dst)
    print("shifted nodes:", kinds)

def audio(path, seconds):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-stream_loop", "-1", "-i", path, "-t", str(seconds), "-ar", "16000", "-ac", "1", "-f", "f32le", "-"], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.float32)[None]

pre_path, enc_path, clips = sys.argv[1], sys.argv[2], sorted(glob.glob(sys.argv[3]))
signed = enc_path + ".s8"
if not os.path.exists(signed):
    shift(enc_path, signed)
pre = ort.InferenceSession(pre_path, providers=["CPUExecutionProvider"])
def feats(path, s):
    a = audio(path, s)
    f, n = pre.run(None, dict(zip([i.name for i in pre.get_inputs()], [a, np.array([a.shape[1]], np.int64)])))
    return f, n
def session(p, threads):
    o = ort.SessionOptions()
    if threads: o.intra_op_num_threads = threads
    return ort.InferenceSession(p, o, providers=["CPUExecutionProvider"])
for threads in (0, 1):
    s = {"u8": session(enc_path, threads), "s8": session(signed, threads)}
    names = [i.name for i in s["u8"].get_inputs()]
    print("inputs", [(i.name, i.shape) for i in s["u8"].get_inputs()]) if not threads else None
    extra = {}
    for i in s["u8"].get_inputs()[2:]:
        extra[i.name] = np.zeros([d if isinstance(d, int) else 1 for d in i.shape], np.float32)
        extra[i.name].flat[0] = 1
    x = feats(clips[0], 10)
    for k in s: s[k].run(None, {**dict(zip(names, x)), **extra})
    t = {"u8": [], "s8": []}
    for r in range(8 if threads == 0 else 4):
        for k in (("u8", "s8") if r % 2 else ("s8", "u8")):
            b = time.perf_counter(); s[k].run(None, {**dict(zip(names, x)), **extra}); t[k].append(time.perf_counter() - b)
    m = {k: statistics.median(v) * 1000 for k, v in t.items()}
    print(f"threads={threads or 'default'} 10 s: u8 {m['u8']:.0f} ms, s8 {m['s8']:.0f} ms, gain {m['u8'] / m['s8']:.2f}x  (min {min(t['u8'])*1000:.0f}/{min(t['s8'])*1000:.0f})")
    if threads == 0:
        for c in clips:
            f = feats(c, 6)
            u, v = (s[k].run(None, {**dict(zip(names, f)), **extra})[0] for k in ("u8", "s8"))
            print(f"  {os.path.basename(c)}: identical={np.array_equal(u, v)} maxdiff={np.abs(u - v).max():.3g} scale={np.abs(u).max():.3g}")
    del s
