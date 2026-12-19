#pragma once

#include "giga_edge/lib/data_reader/data_reader.h"

#include <string>
#include <utility>

namespace giga_edge {

namespace data_reader {

template<typename SpanPtr>
SpanPtr&& EnsureNotNull(SpanPtr&& span, const std::string& path) {
  if (!span) {
    throw ReaderException("Data reader failed to read path " + path);
  }
  return std::forward<SpanPtr>(span);
}

inline std::string ToString(IDataSpan& span) {
  return std::string(span.View());
}

inline std::string ToString(const IMovableDataSpanPtr& span) {
  return ToString(*span);
}

} // namespace data_reader

using data_reader::EnsureNotNull;
using data_reader::ToString;

} // namespace giga_edge
