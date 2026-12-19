#pragma once

#include "giga_edge/lib/data_reader/span.h"

// latin.cpp uses std::algorithms that it gets only through the SDK's own headers.
#include <algorithm>
#include <filesystem>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>

namespace giga_edge {

class ReaderException : public std::runtime_error {
  using std::runtime_error::runtime_error;
};

class IDataReader {
public:
  virtual ~IDataReader() = default;
  virtual IMovableDataSpanPtr ReadTransientData(const std::string& file_path) = 0;
  virtual IDataSpanPtr ReadPersistentData(const std::string& file_path) = 0;
  virtual std::optional<std::string> GetPathPrefix() const {
    return std::nullopt;
  }
  virtual bool Exists(const std::filesystem::path& path) {
    throw ReaderException("Exists is not supported by this data reader: " + path.string());
  }
};

using IDataReaderPtr = std::shared_ptr<IDataReader>;

} // namespace giga_edge
