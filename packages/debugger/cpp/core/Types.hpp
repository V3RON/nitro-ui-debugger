#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nitrodebugger {

inline constexpr int kProtocolVersion = 1;
inline constexpr int kLinkVersion = 1;
inline constexpr size_t kMaxMessageBytes = 1024 * 1024;
inline constexpr size_t kMaxFrameBytes = 16 * 1024 * 1024;
inline constexpr std::chrono::milliseconds kHeartbeatInterval{2'000};
inline constexpr int kHeartbeatMaxMissedPongs = 3;
inline constexpr uint16_t kCloseHeartbeatTimeout = 4002;
inline constexpr std::chrono::milliseconds kCallTimeout{10'000};

enum class ErrorCode { TargetUnavailable, MethodNotFound, InvalidParams, Timeout, Internal };

std::string_view errorCodeName(ErrorCode code);

struct Error {
  std::string code;
  std::string message;
};

struct Result {
  std::string json = "null";
  std::optional<Error> error;
  std::vector<std::string> channels;

  bool ok() const { return !error.has_value(); }

  static Result success(std::string json = "null", std::vector<std::string> channels = {});
  static Result failure(ErrorCode code, std::string message);
  static Result failureFromText(std::string_view text);
};

struct Request {
  std::string method;
  std::string params;
  std::vector<std::string> channels;
  uint64_t connection = 0;
};

using Responder = std::function<void(Result)>;

using Handler = std::function<void(const Request&, Responder)>;

using EventListener = std::function<void(const std::string& event, const std::string& params)>;
using EnabledListener = std::function<void(bool enabled)>;
using Completion = std::function<void(const Result&)>;

}
