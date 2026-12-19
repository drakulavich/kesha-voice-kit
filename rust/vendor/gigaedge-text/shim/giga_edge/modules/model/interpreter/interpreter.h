#pragma once

#include "giga_edge/lib/data_reader/data_reader.h"
#include "giga_edge/lib/environment/environment.h"

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace giga_edge {

struct InterpreterParams {
  enum class InterpreterType { ONNX } type = InterpreterType::ONNX;
  struct {
    std::string use_environment;
    bool use_ort_format = false;
    bool disable_copy_to_ram = false;
  } onnx_params;
};

class Tensor {
public:
  enum class DataType { FLOAT32, INT64 };

  Tensor(DataType type, int rank) : type_(type), shape_(static_cast<size_t>(rank), 0) {}

  DataType GetDataType() const { return type_; }
  int DimsNum() const { return static_cast<int>(shape_.size()); }
  const std::vector<int>& GetShape() const { return shape_; }
  int64_t* Int64Data() { return ints_.data(); }
  const float* FloatData() const { return floats_.data(); }

private:
  friend class Interpreter;

  DataType type_;
  std::vector<int> shape_;
  std::vector<int64_t> ints_;
  std::vector<float> floats_;
};

using TensorPtr = std::shared_ptr<Tensor>;

// A model of the text stage: int64 inputs, one float output, run by the callback of the environment.
class Interpreter {
public:
  using Tensors = std::map<std::string, TensorPtr>;

  Interpreter(std::string model, Environment environment, Tensors inputs, Tensors outputs);

  void Invoke();
  TensorPtr Input(const std::string& name) const { return inputs_.at(name); }
  TensorPtr Output(const std::string& name) const { return outputs_.at(name); }
  std::vector<std::string> InputNames() const;
  std::vector<std::string> OutputNames() const;
  void ResizeInput(const std::string& name, const int* dims, int dims_count);

private:
  std::string model_;
  Environment environment_;
  Tensors inputs_;
  Tensors outputs_;
};

using InterpreterPtr = std::shared_ptr<Interpreter>;

InterpreterPtr MakeInterpreter(
  const InterpreterParams& params,
  const std::string& path,
  const IDataReaderPtr& data_reader,
  const std::map<std::string, EnvironmentPtr>* environments
);

} // namespace giga_edge
