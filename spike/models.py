import numpy as np, onnx
from onnx import numpy_helper
m = onnx.load("m/u8/encoder-model.onnx"); init = {t.name: t for t in m.graph.initializer}
mat = {n.input[i] for n in m.graph.node if n.op_type == "MatMulInteger" for i in (1, 3)}
conv = {n.input[i] for n in m.graph.node if n.op_type == "ConvInteger" for i in (1, 3)}
assert not mat & conv
for name in mat:
    init[name].CopyFrom(numpy_helper.from_array((numpy_helper.to_array(init[name]) ^ 0x80).view(np.int8), name))
onnx.save(m, "m/mix/encoder-model.onnx")
print("nodes shifted tensors", len(mat), "left unsigned", len(conv))
