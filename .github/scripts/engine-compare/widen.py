import sys

import numpy as np
from safetensors.numpy import load_file, save_file

tensors = load_file(sys.argv[1])
save_file({k: v.astype(np.float32) if v.dtype == np.float16 else v for k, v in tensors.items()}, sys.argv[2])
