#include "gigaedge_text.h"

#include "giga_edge/lib/data_reader/data_reader.h"
#include "giga_edge/modules/model/interpreter/interpreter.h"
#include "giga_edge/modules/tts/interpreter/backends/vits/acoustic/wordpiece.h"
#include "giga_edge/modules/tts/interpreter/backends/vits/text/english.h"
#include "giga_edge/modules/tts/interpreter/backends/vits/text/latin.h"
#include "giga_edge/modules/tts/interpreter/backends/vits/text/morph_dict.h"
#include "giga_edge/modules/tts/interpreter/backends/vits/text/normalizer.h"
#include "giga_edge/modules/tts/interpreter/backends/vits/text/stress.h"
#include "giga_edge/modules/tts/interpreter/backends/vits/utf8.h"

#include <cstdio>
#include <exception>
#include <fstream>
#include <memory>
#include <numeric>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace giga_edge {

namespace {

std::filesystem::path Utf8Path(std::string_view path) {
  return std::filesystem::path(std::u8string(path.begin(), path.end()));
}

class StringSpan : public IDataSpan {
public:
  explicit StringSpan(std::string bytes) : bytes_(std::move(bytes)) {}
  std::pair<const char*, size_t> Get() override { return {bytes_.data(), bytes_.size()}; }

private:
  std::string bytes_;
};

// The SDK turns a part of the stage off when its file is absent; here an absent file is an error.
class FileReader : public IDataReader {
public:
  explicit FileReader(std::filesystem::path root) : root_(std::move(root)) {}

  IMovableDataSpanPtr ReadTransientData(const std::string& file_path) override {
    const auto path = root_ / Utf8Path(file_path);
    std::ifstream file(path, std::ios::binary);
    std::string bytes(file ? std::filesystem::file_size(path) : 0, '\0');
    if (!file.read(bytes.data(), static_cast<std::streamsize>(bytes.size()))) {
      throw ReaderException("cannot read " + file_path);
    }
    return std::make_unique<StringSpan>(std::move(bytes));
  }

  // The SDK only asks whether a model is there; the caller that runs it reads the bytes.
  IDataSpanPtr ReadPersistentData(const std::string& file_path) override {
    if (file_path.ends_with(".onnx") && std::filesystem::is_regular_file(root_ / Utf8Path(file_path))) {
      return std::make_shared<StringSpan>("");
    }
    return ReadTransientData(file_path);
  }

  bool Exists(const std::filesystem::path&) override { return true; }

private:
  std::filesystem::path root_;
};

std::vector<std::string> Names(const Interpreter::Tensors& tensors) {
  std::vector<std::string> names;
  for (const auto& [name, tensor] : tensors) {
    names.push_back(name);
  }
  return names;
}

template<typename Dims>
size_t ElementCount(const Dims& shape) {
  return std::accumulate(shape.begin(), shape.end(), size_t{1}, [](size_t count, auto dim) {
    return count * static_cast<size_t>(dim);
  });
}

} // namespace

Interpreter::Interpreter(std::string model, Environment environment, Tensors inputs, Tensors outputs)
  : model_(std::move(model))
  , environment_(environment)
  , inputs_(std::move(inputs))
  , outputs_(std::move(outputs)) {}

std::vector<std::string> Interpreter::InputNames() const { return Names(inputs_); }
std::vector<std::string> Interpreter::OutputNames() const { return Names(outputs_); }

void Interpreter::ResizeInput(const std::string& name, const int* dims, int dims_count) {
  auto& tensor = *inputs_.at(name);
  tensor.shape_.assign(dims, dims + dims_count);
  tensor.ints_.assign(ElementCount(tensor.shape_), 0);
}

void Interpreter::Invoke() {
  std::vector<std::vector<size_t>> shapes;
  shapes.reserve(inputs_.size());
  std::vector<gigaedge_input> inputs;
  for (const auto& [name, tensor] : inputs_) {
    const auto& shape = shapes.emplace_back(tensor->shape_.begin(), tensor->shape_.end());
    inputs.push_back({{name.data(), name.size()}, shape.data(), shape.size(), tensor->ints_.data()});
  }
  gigaedge_logits logits{};
  gigaedge_error error{};
  if (environment_.run(
        environment_.context, {model_.data(), model_.size()}, inputs.data(), inputs.size(), &logits, &error
      ) != 0) {
    throw std::runtime_error(error.message);
  }
  auto& output = *outputs_.at("logits");
  output.shape_.assign(logits.shape, logits.shape + logits.rank);
  output.floats_.assign(logits.data, logits.data + ElementCount(output.shape_));
}

InterpreterPtr MakeInterpreter(
  const InterpreterParams& params,
  const std::string& path,
  const IDataReaderPtr&,
  const std::map<std::string, EnvironmentPtr>* environments
) {
  struct Input {
    const char* name;
    int rank;
  };
  struct Model {
    std::vector<Input> inputs;
    int logits_rank;
  };
  static const std::map<std::string, Model> models{
    {"stress.onnx", {{{"input_ids", 2}, {"attention_mask", 2}, {"token_type_ids", 2}}, 3}},
    {"homographs.onnx", {{{"input_ids", 2}, {"homo_start_ids", 1}, {"homo_end_ids", 1}}, 2}},
    {"homographs2.onnx", {{{"input_ids", 2}, {"attention_mask", 2}}, 2}},
  };
  const auto& model = models.at(path);
  Interpreter::Tensors inputs;
  for (const auto& input : model.inputs) {
    inputs.emplace(input.name, std::make_shared<Tensor>(Tensor::DataType::INT64, input.rank));
  }
  Interpreter::Tensors outputs{
    {"logits", std::make_shared<Tensor>(Tensor::DataType::FLOAT32, model.logits_rank)},
  };
  return std::make_shared<Interpreter>(
    path, *environments->at(params.onnx_params.use_environment), std::move(inputs), std::move(outputs)
  );
}

} // namespace giga_edge

namespace vits = giga_edge::vits;

namespace {

constexpr const char* kEnvironment = "host";

std::string_view View(gigaedge_str text) { return {text.data, text.size}; }
gigaedge_str Str(std::string_view text) { return {text.data(), text.size()}; }

std::u32string DecodeAlphabet(std::string_view text) {
  std::u32string symbols;
  for (size_t pos = 0; pos < text.size();) {
    const auto symbol = vits::DecodeUtf8(text, pos);
    symbols += symbol.value;
    pos += symbol.size;
  }
  return symbols;
}

vits::Stresser MakeStresser(
  const giga_edge::IDataReaderPtr& reader, const std::map<std::string, giga_edge::EnvironmentPtr>& environments
) {
  vits::StressParams params;
  params.environment = kEnvironment;
  return vits::Stresser(params, "", reader, &environments);
}

template<typename Body>
int Guard(gigaedge_error* error, const Body& body) noexcept {
  try {
    body();
    return 0;
  } catch (const std::exception& exception) {
    std::snprintf(error->message, sizeof(error->message), "%s", exception.what());
  } catch (...) {
    std::snprintf(error->message, sizeof(error->message), "unknown C++ exception");
  }
  return 1;
}

} // namespace

// Assembled as VitsTtsInterpreter::Initialize of the SDK does it.
struct gigaedge_text {
  gigaedge_text(
    const giga_edge::IDataReaderPtr& reader,
    std::u32string symbols,
    const std::map<std::string, giga_edge::EnvironmentPtr>& environments
  )
    : alphabet(std::move(symbols))
    , stresser(MakeStresser(reader, environments))
    , english(*reader, "english.dict", false)
    , normalizer(
        *reader,
        "",
        {},
        [this](std::string_view word) {
          auto reading = english.Read(word);
          return reading.empty() ? vits::Transliterate(word) : reading;
        },
        [this](std::string_view word) { return stresser.KnowsWord(word); },
        vits::LoadMorphWordInfo(*reader, "", false)
      ) {}
  gigaedge_text(const gigaedge_text&) = delete;
  gigaedge_text& operator=(const gigaedge_text&) = delete;

  std::u32string alphabet;
  vits::Stresser stresser;
  vits::EnglishReader english;
  vits::TextNormalizer normalizer;
};

int gigaedge_text_open(
  gigaedge_str directory,
  gigaedge_str alphabet,
  gigaedge_run_model run,
  void* context,
  gigaedge_text** out,
  gigaedge_error* error
) {
  return Guard(error, [&] {
    const auto reader = std::make_shared<giga_edge::FileReader>(giga_edge::Utf8Path(View(directory)));
    const std::map<std::string, giga_edge::EnvironmentPtr> environments{
      {kEnvironment, std::make_shared<giga_edge::Environment>(giga_edge::Environment{run, context})},
    };
    *out = new gigaedge_text(reader, DecodeAlphabet(View(alphabet)), environments);
  });
}

int gigaedge_text_prepare(
  gigaedge_text* text, gigaedge_str input, gigaedge_on_sentence on_sentence, void* context, gigaedge_error* error
) {
  return Guard(error, [&] {
    for (const auto& sentence : text->normalizer.Normalize(View(input))) {
      const auto items = text->stresser.Stress(sentence.text);
      const auto stressed = vits::StressedText(items);
      const auto prepared = text->stresser.Prepare(items, text->alphabet);
      std::vector<gigaedge_word> words;
      for (const auto& word : prepared.words) {
        words.push_back({word.plain.begin, word.plain.size, word.marked.begin, word.marked.size});
      }
      const gigaedge_sentence result{
        Str(sentence.text), Str(stressed),    Str(prepared.plain),     Str(prepared.marked),
        words.data(),       words.size(),     sentence.pause_after_ms,
      };
      on_sentence(context, &result);
    }
  });
}

void gigaedge_text_close(gigaedge_text* text) { delete text; }

struct gigaedge_wordpiece {
  vits::WordPiece tokenizer;
};

int gigaedge_wordpiece_open(gigaedge_str vocab, gigaedge_wordpiece** out, gigaedge_error* error) {
  return Guard(error, [&] { *out = new gigaedge_wordpiece{vits::WordPiece(View(vocab))}; });
}

int gigaedge_wordpiece_tokenize(
  const gigaedge_wordpiece* wordpiece,
  gigaedge_str text,
  gigaedge_on_token on_token,
  void* context,
  gigaedge_error* error
) {
  return Guard(error, [&] {
    for (const auto& token : wordpiece->tokenizer.Tokenize(View(text))) {
      const gigaedge_token result{token.id, token.range.begin, token.range.size, token.unknown};
      on_token(context, &result);
    }
  });
}

void gigaedge_wordpiece_close(gigaedge_wordpiece* wordpiece) { delete wordpiece; }
