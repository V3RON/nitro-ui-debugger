#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nitrodebugger {

enum class ChannelError { Aborted, Invalid, NotAccepted, Stalled, Closed, Stopped };

inline std::string_view channelErrorName(ChannelError error) {
  switch (error) {
    case ChannelError::Aborted: return "aborted";
    case ChannelError::Invalid: return "invalid";
    case ChannelError::NotAccepted: return "not-accepted";
    case ChannelError::Stalled: return "stalled";
    case ChannelError::Closed: return "closed";
    case ChannelError::Stopped: return "stopped";
  }
  return "aborted";
}

struct ChannelRead {
  std::vector<uint8_t> bytes;
  bool end = false;
  std::optional<ChannelError> error;
};

class Channel {
public:
  using Done = std::function<void(std::optional<ChannelError>)>;
  using ReadDone = std::function<void(ChannelRead)>;

  virtual ~Channel() = default;

  virtual const std::string& id() const = 0;
  virtual size_t credit() const = 0;
  virtual void write(std::vector<uint8_t> bytes, Done done = {}) = 0;
  virtual void whenCredit(Done done) = 0;
  virtual void end(Done done = {}) = 0;
  virtual void abort() = 0;
  virtual void read(ReadDone done) = 0;
  virtual void stop() = 0;
};

}
