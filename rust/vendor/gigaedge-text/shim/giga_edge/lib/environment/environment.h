#pragma once

#include "gigaedge_text.h"

#include <memory>

namespace giga_edge {

// Who runs the models; the SDK passes it from the stresser to MakeInterpreter.
struct Environment {
  gigaedge_run_model run;
  void* context;
};

using EnvironmentPtr = std::shared_ptr<Environment>;

} // namespace giga_edge
