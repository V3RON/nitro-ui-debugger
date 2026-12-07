#pragma once

#include "../core/RoutingThread.hpp"

#include <functional>
#include <string>

namespace nitrodebugger::wire {

using Time = RoutingThread::TimePoint;

struct Env {
  std::function<Time()> now;
  std::function<void(std::string)> warn;
  std::function<void(std::function<void()>)> defer;
  std::function<std::string()> generateId;
};

struct Deadline {
  Time at;
  uint64_t order = 0;

  bool operator<(const Deadline& other) const { return at != other.at ? at < other.at : order < other.order; }
};

}
