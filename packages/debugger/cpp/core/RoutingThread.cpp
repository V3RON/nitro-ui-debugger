#include "nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "RoutingThread.hpp"

namespace nitrodebugger {

RoutingThread::RoutingThread(Clock clock)
    : _clock(clock ? std::move(clock) : Clock([] { return std::chrono::steady_clock::now(); })) {
  // run() takes the lock first, so it cannot run a task before _threadId is set.
  std::lock_guard lock(_mutex);
  _thread = std::thread([this] { run(); });
  _threadId = _thread.get_id();
}

RoutingThread::~RoutingThread() {
  stop();
}

void RoutingThread::setTaskWrapper(Wrapper wrapper) {
  std::lock_guard lock(_mutex);
  _wrapper = wrapper ? std::make_shared<const Wrapper>(std::move(wrapper)) : nullptr;
}

void RoutingThread::post(Task task) {
  std::lock_guard lock(_mutex);
  if (_stopped) return;
  _tasks.push_back(std::move(task));
  _work.notify_one();
}

void RoutingThread::postAfter(std::chrono::milliseconds delay, Task task) {
  std::lock_guard lock(_mutex);
  if (_stopped) return;
  _timers.emplace(_clock() + delay, std::move(task));
  _work.notify_one();
}

void RoutingThread::wake() {
  std::lock_guard lock(_mutex);
  _work.notify_one();
}

void RoutingThread::waitIdle() {
  std::unique_lock lock(_mutex);
  _idle.wait(lock, [this] {
    return _stopped || (_tasks.empty() && !_busy && (_timers.empty() || _timers.begin()->first > _clock()));
  });
}

void RoutingThread::stop() {
  {
    std::lock_guard lock(_mutex);
    _stopped = true;
    _work.notify_one();
    _idle.notify_all();
  }
  if (_thread.joinable()) _thread.join();
}

void RoutingThread::run() {
  std::unique_lock lock(_mutex);
  while (!_stopped) {
    const TimePoint now = _clock();
    while (!_timers.empty() && _timers.begin()->first <= now) {
      _tasks.push_back(std::move(_timers.begin()->second));
      _timers.erase(_timers.begin());
    }
    if (!_tasks.empty()) {
      Task task = std::move(_tasks.front());
      _tasks.pop_front();
      auto wrapper = _wrapper;
      _busy = true;
      lock.unlock();
      if (wrapper) {
        (*wrapper)(task);
      } else {
        task();
      }
      wrapper = nullptr;
      task = nullptr; // release captures outside the lock
      lock.lock();
      _busy = false;
      continue;
    }
    _idle.notify_all();
    if (_timers.empty()) {
      _work.wait(lock);
    } else {
      _work.wait_for(lock, _timers.begin()->first - now);
    }
  }
}

} // namespace nitrodebugger

#endif
