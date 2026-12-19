# int8 as in k2-fsa/sherpa-onnx#4179: depthwise and subsampling convolutions stay float32.
import sys

import onnx
from onnxruntime.quantization import QuantType, quantize_dynamic

src, dst = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
graph = onnx.load(src, load_external_data=False).graph
keep = [n.name for n in graph.node if n.op_type == "Conv" and ("/depthwise_conv/" in n.name or "/pre_encode/" in n.name)]
print(len([n for n in graph.node if n.op_type == "Conv"]), "convolutions,", len(keep), "kept in float32")
assert len(keep) == 29, keep
if dst:
    quantize_dynamic(src, dst, weight_type=QuantType.QUInt8, nodes_to_exclude=keep)
