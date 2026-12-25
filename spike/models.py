import numpy as np, onnx
from onnx import numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic
m = onnx.load("m/u8/encoder-model.onnx"); init = {t.name: t for t in m.graph.initializer}
for name in {n.input[i] for n in m.graph.node if n.op_type in ("MatMulInteger", "ConvInteger") for i in (1, 3)}:
    init[name].CopyFrom(numpy_helper.from_array((numpy_helper.to_array(init[name]) ^ 0x80).view(np.int8), name))
onnx.save(m, "m/s8/encoder-model.onnx"); del m, init
g = onnx.load("fp/encoder-model.onnx", load_external_data=False).graph
keep = [n.name for n in g.node if n.op_type == "Conv" and ("/depthwise_conv/" in n.name or "/pre_encode/" in n.name)]
quantize_dynamic("fp/encoder-model.onnx", "m/sym/encoder-model.onnx", per_channel=True, weight_type=QuantType.QInt8, nodes_to_exclude=keep)
for k in ("u8", "s8", "sym"):
    m = onnx.load(f"m/{k}/encoder-model.onnx"); init = {t.name: t for t in m.graph.initializer}
    zp = [numpy_helper.to_array(init[n.input[3]]) for n in m.graph.node if n.op_type == "MatMulInteger"]
    print(k, "nodes", len(zp), "zp all zero:", sum(not z.any() for z in zp), "zp uniform:", sum((z == z.flat[0]).all() for z in zp), "dtype", zp[0].dtype)
