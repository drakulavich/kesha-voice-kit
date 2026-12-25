import os, resource, statistics, sys, time
import numpy as np, onnxruntime as ort
mode, path, tag = sys.argv[1:4]
o = ort.SessionOptions()
if mode == "block4": o.add_session_config_entry("session.dynamic_block_base", "4")
if mode == "denormal": o.add_session_config_entry("session.set_denormal_as_zero", "1")
if mode == "save":
    o.optimized_model_filepath = path + ".opt.onnx"
    o.add_session_config_entry("session.optimized_model_external_initializers_file_name", os.path.basename(path) + ".opt.data")
    o.add_session_config_entry("session.optimized_model_external_initializers_min_size_in_bytes", "1024")
    o.add_session_config_entry("session.save_external_prepacked_constant_initializers", "1")
if mode == "saved":
    path += ".opt.onnx"; o.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
b = time.perf_counter(); s = ort.InferenceSession(path, o, providers=["CPUExecutionProvider"]); load = time.perf_counter() - b
rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024
x = np.random.default_rng(0).standard_normal((1, 128, 1000), np.float32)
f = dict(zip([i.name for i in s.get_inputs()], (x, np.array([1000], np.int64))))
b = time.perf_counter(); out = s.run(None, f)[0]; first = time.perf_counter() - b
t = []
for _ in range(12):
    b = time.perf_counter(); s.run(None, f); t.append(time.perf_counter() - b)
ref = f"ref-{tag}.npy"
if not os.path.exists(ref): np.save(ref, out)
r = np.load(ref)
print(f"OPT {ort.__version__} {tag} {mode}: load {load:.2f}s peak {rss} MB first {first*1000:.0f} median {statistics.median(t)*1000:.0f} min {min(t)*1000:.0f} max {max(t)*1000:.0f} ms | same as first run {np.array_equal(out, r)} maxdiff {np.abs(out-r).max():.2g}")
