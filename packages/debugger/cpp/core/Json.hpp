// Reading and writing the JSON messages of the protocol, on top of yyjson.
#pragma once

#include "Types.hpp"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nitrodebugger::json {

bool isValid(std::string_view text);

/** A string literal with quotes. Invalid UTF-8 becomes U+FFFD. */
std::string quote(std::string_view value);

/** `["a","b"]` */
std::string array(const std::vector<std::string>& rawItems);

/** Builds one object, field by field. */
class Object {
public:
  Object& string(std::string_view key, std::string_view value);
  Object& number(std::string_view key, int64_t value);
  Object& boolean(std::string_view key, bool value);
  /** `rawJson` must already be valid JSON. */
  Object& raw(std::string_view key, std::string_view rawJson);
  std::string str() const { return "{" + _body + "}"; }

private:
  std::string _body;
};

/** A received message. A request has an id and a method, a response only an id, an event only a method. */
struct Message {
  /** The id exactly as it was written, to echo in the response. */
  std::optional<std::string> rawId;
  int64_t id = 0;
  std::optional<std::string> method;
  std::string params = "null";
  std::string result = "null";
  std::optional<Error> error;
  std::vector<std::string> channels;
};

/** Nothing for text that isn't a message. */
std::optional<Message> parseMessage(std::string_view text);

std::string request(int64_t id, std::string_view method, const std::optional<std::string>& params);
std::string response(std::string_view rawId, const Result& result);
std::string event(std::string_view method, const std::optional<std::string>& params,
                  const std::vector<std::string>& channels = {});

} // namespace nitrodebugger::json
