#pragma once

#include "Types.hpp"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nitrodebugger::json {

bool isValid(std::string_view text);

std::string quote(std::string_view value);

std::string array(const std::vector<std::string>& rawItems);

class Object {
public:
  Object& string(std::string_view key, std::string_view value);
  Object& number(std::string_view key, int64_t value);
  Object& boolean(std::string_view key, bool value);
  Object& raw(std::string_view key, std::string_view rawJson);
  std::string str() const { return "{" + _body + "}"; }

private:
  std::string _body;
};

struct Message {
  std::optional<std::string> rawId;
  int64_t id = 0;
  std::optional<std::string> method;
  std::string params = "null";
  std::string result = "null";
  std::optional<Error> error;
  std::vector<std::string> channels;
};

std::optional<Message> parseMessage(std::string_view text);

std::string request(int64_t id, std::string_view method, const std::optional<std::string>& params);
std::string response(std::string_view rawId, const Result& result);
std::string event(std::string_view method, const std::optional<std::string>& params,
                  const std::vector<std::string>& channels = {});

}
