// The thread handlers and listeners run on (SPEC §6.5, §8.1).
#pragma once

#include <chrono>
#include <condition_variable>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <thread>

namespace nitrodebugger {

class RoutingThread {
public:
  using TimePoint = std::chrono::steady_clock::time_point;
  using Clock = std::function<TimePoint()>;
  using Task = std::function<void()>;
  /** Runs one task. */
  using Wrapper = std::function<void(const Task&)>;

  /** An empty clock means std::chrono::steady_clock. Tests pass their own. */
  explicit RoutingThread(Clock clock = {});
  ~RoutingThread();

  RoutingThread(const RoutingThread&) = delete;
  RoutingThread& operator=(const RoutingThread&) = delete;

  /**
   * Runs every later task inside `wrapper`. This is a plain thread: on iOS the
   * wrapper adds an `@autoreleasepool`, on Android it attaches to the JVM.
   */
  void setTaskWrapper(Wrapper wrapper);
  /** Runs `task` after everything posted before it. */
  void post(Task task);
  void postAfter(std::chrono::milliseconds delay, Task task);
  TimePoint now() const { return _clock(); }
  bool isCurrent() const { return std::this_thread::get_id() == _threadId; }
  /** Re-reads the clock. Needed only after a test moves its own clock. A test seam, kept on purpose. */
  void wake();
  /** Blocks until nothing is queued, running or due. Never call it on this thread. A test seam, kept on purpose. */
  void waitIdle();
  /** Drops what is queued and joins the thread. Never call it on this thread. */
  void stop();

private:
  void run();

  Clock _clock;
  std::shared_ptr<const Wrapper> _wrapper;
  std::mutex _mutex;
  std::condition_variable _work;
  std::condition_variable _idle;
  std::deque<Task> _tasks;
  std::multimap<TimePoint, Task> _timers;
  bool _busy = false;
  bool _stopped = false;
  std::thread _thread;
  std::thread::id _threadId;
};

} // namespace nitrodebugger
