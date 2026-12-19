"""Keeps one onnx-asr model loaded: a JSON request per line in, a JSON reply per line out."""
import json
import resource
import sys
import time

import onnx_asr
import onnxruntime as rt
import soundfile as sf

name, path, quantization, threads = sys.argv[1:5]
options = rt.SessionOptions()
options.intra_op_num_threads = int(threads)
options.inter_op_num_threads = 1
start = time.perf_counter()
model = onnx_asr.load_model(name, path, quantization=None if quantization == "fp32" else quantization, sess_options=options, providers=["CPUExecutionProvider"])
print(json.dumps({"loadSeconds": time.perf_counter() - start}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    start = time.perf_counter()
    audio, rate = sf.read(request["path"], dtype="float32")
    extra = {"language": request["language"]} if request["language"] else {}
    text = model.recognize(audio, sample_rate=rate, **extra)
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    print(json.dumps({"hyp": text, "seconds": time.perf_counter() - start, "audioSeconds": len(audio) / rate, "peakKb": peak}), flush=True)
