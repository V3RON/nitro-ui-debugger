// What a Link needs from whoever owns it. A Link is not thread-safe: the owner
// serializes every call into it (DeviceLink does; the tests are single-threaded).
#pragma once

#include "../core/RoutingThread.hpp"

#include <functional>
#include <string>

namespace nitrodebugger::wire {

using Time = RoutingThread::TimePoint;

struct Env {
  std::function<Time()> now;
  std::function<void(std::string)> warn;
  /** Runs a user's callback later, never inside the current call. */
  std::function<void(std::function<void()>)> defer;
  /** Ids of new channels: 1 to 32 characters from [A-Za-z0-9-]. */
  std::function<std::string()> generateId;
};

/** A deadline, ordered as the TypeScript link's timers fire: by time, then by when it was set. */
struct Deadline {
  Time at;
  uint64_t order = 0;

  bool operator<(const Deadline& other) const { return at != other.at ? at < other.at : order < other.order; }
};

} // namespace nitrodebugger::wire
