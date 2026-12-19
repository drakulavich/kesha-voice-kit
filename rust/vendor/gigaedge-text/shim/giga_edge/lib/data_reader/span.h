#pragma once

#include <cstddef>
#include <memory>
#include <string_view>
#include <utility>

namespace giga_edge {

class IDataSpan {
public:
  virtual ~IDataSpan() = default;
  virtual std::pair<const char*, size_t> Get() = 0;
  std::string_view View() {
    const auto data = Get();
    return {data.first, data.second};
  }
};

using IDataSpanPtr = std::shared_ptr<IDataSpan>;
using IMovableDataSpanPtr = std::unique_ptr<IDataSpan>;

} // namespace giga_edge
