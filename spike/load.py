"""Patch the shipped encoder in memory (one data_type byte and XOR 0x80 per MatMulInteger weight and zero point), no re-encoding."""
import collections, sys, time, resource
import numpy as np, onnxruntime as ort
mode, path = sys.argv[1], sys.argv[2]
def varint(b, i):
    v = s = 0
    while True:
        c = int(b[i]); i += 1; v |= (c & 127) << s; s += 7
        if c < 128: return v, i
def fields(b, i, end):
    while i < end:
        k, i = varint(b, i); f, w = k >> 3, k & 7
        if w == 0: at = i; v, i = varint(b, i); yield f, at, i, v
        elif w == 2: n, i = varint(b, i); yield f, i, i + n, None; i += n
        elif w == 5: yield f, i, i + 4, None; i += 4
        else: yield f, i, i + 8, None; i += 8
def patch(b):
    text = lambda a, z: b[a:z].tobytes().decode()
    g = next((a, z) for f, a, z, _ in fields(b, 0, len(b)) if f == 7)
    want, init, ops = set(), {}, collections.Counter()
    for f, a, z, _ in fields(b, *g):
        if f == 1:
            ins, op = [], ""
            for ff, x, y, _ in fields(b, a, z):
                if ff == 1: ins.append(text(x, y))
                if ff == 4: op = text(x, y)
            ops[op] += 1
            if op == "MatMulInteger": want |= {ins[1], ins[3]}
        if f == 5:
            name = dt = raw = None; other = []
            for ff, x, y, v in fields(b, a, z):
                if ff == 8: name = text(x, y)
                elif ff == 2: dt = (x, v)
                elif ff == 9: raw = (x, y)
                elif ff != 1: other.append(ff)
            init[name] = (dt, raw, other)
    kinds = collections.Counter((init[n][0][1], init[n][1] is not None, tuple(init[n][2])) for n in want)
    for n in want:
        (at, v), raw, _ = init[n]
        assert v == 2 and raw, (n, init[n])
        b[at] = 3; b[raw[0]:raw[1]] ^= 0x80
    return kinds, ops["MatMulInteger"], ops["ConvInteger"]
t0 = time.perf_counter(); src = path; note = ""
if mode != "file":
    b = np.fromfile(path, np.uint8); t1 = time.perf_counter()
    if mode == "patched":
        note = str(patch(b))
    t2 = time.perf_counter(); src = b.tobytes(); del b
    note += f" read {t1-t0:.2f}s patch {t2-t1:.2f}s"
s = ort.InferenceSession(src, providers=["CPUExecutionProvider"]); t = time.perf_counter() - t0
rss_load = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024
x = np.random.default_rng(0).standard_normal((1, 128, 1000), np.float32)
ins = [i.name for i in s.get_inputs()]
out = s.run(None, dict(zip(ins, (x, np.array([1000], np.int64)))))[0]
np.save(f"out-{mode}.npy", out)
same = "" if mode == "file" else f" output identical to file: {np.array_equal(out, np.load('out-file.npy'))}"
print(f"LOAD {mode}: {t:.2f}s total, peak {rss_load} MB{same} {note}")
