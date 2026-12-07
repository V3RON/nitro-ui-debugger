#include "nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "Json.hpp"

#include "NdYyjson.hpp"

#include <charconv>
#include <cstdlib>
#include <memory>

namespace nitrodebugger::json {
namespace {

// Numbers stay as written, so params and results pass through without losing precision.
constexpr yyjson_read_flag kReadFlags = YYJSON_READ_NUMBER_AS_RAW;

using Document = std::unique_ptr<yyjson_doc, decltype(&yyjson_doc_free)>;

Document read(std::string_view text) {
  // Without YYJSON_READ_INSITU yyjson does not write to the input.
  return Document(yyjson_read_opts(const_cast<char*>(text.data()), text.size(), kReadFlags, nullptr, nullptr),
                  &yyjson_doc_free);
}

std::optional<std::string> writeString(std::string_view value) {
  yyjson_mut_doc* doc = yyjson_mut_doc_new(nullptr);
  if (doc == nullptr) return std::nullopt;
  yyjson_mut_doc_set_root(doc, yyjson_mut_strn(doc, value.data(), value.size()));
  size_t length = 0;
  char* written = yyjson_mut_write(doc, YYJSON_WRITE_NOFLAG, &length);
  yyjson_mut_doc_free(doc);
  if (written == nullptr) return std::nullopt;
  std::string out(written, length);
  std::free(written);
  return out;
}

/** The length of the UTF-8 sequence at `at`, or 0 if it is not a valid one. */
size_t utf8SequenceLength(std::string_view s, size_t at) {
  const auto byte = [&](size_t i) { return static_cast<unsigned char>(s[i]); };
  const unsigned char first = byte(at);
  if (first < 0x80) return 1;
  size_t length = 0;
  unsigned char low = 0x80;
  unsigned char high = 0xBF;
  if (first >= 0xC2 && first <= 0xDF) {
    length = 2;
  } else if (first >= 0xE0 && first <= 0xEF) {
    length = 3;
    if (first == 0xE0) low = 0xA0;
    if (first == 0xED) high = 0x9F; // surrogates
  } else if (first >= 0xF0 && first <= 0xF4) {
    length = 4;
    if (first == 0xF0) low = 0x90;
    if (first == 0xF4) high = 0x8F;
  } else {
    return 0;
  }
  if (at + length > s.size()) return 0;
  if (byte(at + 1) < low || byte(at + 1) > high) return 0;
  for (size_t i = 2; i < length; i++) {
    if (byte(at + i) < 0x80 || byte(at + i) > 0xBF) return 0;
  }
  return length;
}

std::string sanitize(std::string_view value) {
  std::string out;
  out.reserve(value.size());
  for (size_t i = 0; i < value.size();) {
    const size_t length = utf8SequenceLength(value, i);
    if (length == 0) {
      out += "\xEF\xBF\xBD";
      i++;
    } else {
      out += value.substr(i, length);
      i += length;
    }
  }
  return out;
}

std::string writeValue(yyjson_val* value) {
  size_t length = 0;
  char* written = yyjson_val_write(value, YYJSON_WRITE_NOFLAG, &length);
  if (written == nullptr) return "null";
  std::string out(written, length);
  std::free(written);
  return out;
}

/** A string without U+0000, which would cut it short on the C ABI. */
std::optional<std::string> stringOf(yyjson_val* value) {
  if (!yyjson_is_str(value)) return std::nullopt;
  std::string out(yyjson_get_str(value), yyjson_get_len(value));
  if (out.find('\0') != std::string::npos) return std::nullopt;
  return out;
}

std::string quotedArray(const std::vector<std::string>& values) {
  std::vector<std::string> items;
  items.reserve(values.size());
  for (const auto& value : values) items.push_back(quote(value));
  return array(items);
}

} // namespace

bool isValid(std::string_view text) {
  return read(text) != nullptr;
}

std::string quote(std::string_view value) {
  if (auto written = writeString(value)) return *written;
  return writeString(sanitize(value)).value_or("\"\"");
}

std::string array(const std::vector<std::string>& rawItems) {
  std::string out = "[";
  for (const auto& item : rawItems) {
    if (out.size() > 1) out += ',';
    out += item;
  }
  return out + "]";
}

Object& Object::raw(std::string_view key, std::string_view rawJson) {
  if (!_body.empty()) _body += ',';
  _body += quote(key);
  _body += ':';
  _body += rawJson;
  return *this;
}

Object& Object::string(std::string_view key, std::string_view value) {
  return raw(key, quote(value));
}

Object& Object::number(std::string_view key, int64_t value) {
  return raw(key, std::to_string(value));
}

Object& Object::boolean(std::string_view key, bool value) {
  return raw(key, value ? "true" : "false");
}

std::optional<Message> parseMessage(std::string_view text) {
  const Document doc = read(text);
  if (doc == nullptr) return std::nullopt;
  yyjson_val* root = yyjson_doc_get_root(doc.get());
  if (!yyjson_is_obj(root)) return std::nullopt;

  Message message;
  if (yyjson_val* id = yyjson_obj_get(root, "id")) {
    if (!yyjson_is_raw(id)) return std::nullopt;
    const std::string raw(yyjson_get_raw(id), yyjson_get_len(id));
    const auto parsed = std::from_chars(raw.data(), raw.data() + raw.size(), message.id);
    if (parsed.ec != std::errc() || parsed.ptr != raw.data() + raw.size()) return std::nullopt;
    message.rawId = raw;
  }
  if (yyjson_val* method = yyjson_obj_get(root, "method")) {
    message.method = stringOf(method);
    if (!message.method) return std::nullopt;
  }
  if (!message.rawId && !message.method) return std::nullopt;
  if (yyjson_val* params = yyjson_obj_get(root, "params")) message.params = writeValue(params);
  if (yyjson_val* result = yyjson_obj_get(root, "result")) message.result = writeValue(result);
  if (yyjson_val* error = yyjson_obj_get(root, "error"); error != nullptr && !yyjson_is_null(error)) {
    message.error = Error{stringOf(yyjson_obj_get(error, "code")).value_or("Internal"),
                          stringOf(yyjson_obj_get(error, "message")).value_or("")};
  }
  if (yyjson_val* channels = yyjson_obj_get(root, "channels"); yyjson_is_arr(channels)) {
    size_t index = 0;
    size_t count = 0;
    yyjson_val* item = nullptr;
    yyjson_arr_foreach(channels, index, count, item) {
      auto channel = stringOf(item);
      if (!channel) return std::nullopt;
      message.channels.push_back(std::move(*channel));
    }
  }
  return message;
}

std::string request(int64_t id, std::string_view method, const std::optional<std::string>& params) {
  Object object;
  object.number("id", id).string("method", method);
  if (params) object.raw("params", *params);
  return object.str();
}

std::string response(std::string_view rawId, const Result& result) {
  Object object;
  object.raw("id", rawId);
  if (result.error) {
    object.raw("error", Object().string("code", result.error->code).string("message", result.error->message).str());
  } else {
    object.raw("result", result.json);
  }
  if (!result.channels.empty()) object.raw("channels", quotedArray(result.channels));
  return object.str();
}

std::string event(std::string_view method, const std::optional<std::string>& params,
                  const std::vector<std::string>& channels) {
  Object object;
  object.string("method", method);
  if (params) object.raw("params", *params);
  if (!channels.empty()) object.raw("channels", quotedArray(channels));
  return object.str();
}

} // namespace nitrodebugger::json

#endif
