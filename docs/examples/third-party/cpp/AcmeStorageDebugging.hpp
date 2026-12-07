// The debugger domain of a storage library called "Acme Storage".
#pragma once

#include <AcmeStorage/nitro_debug.h>

#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

namespace acmestorage {

/** A thread of the module's own. Destroying it runs what is queued, then joins. */
class Worker {
public:
  Worker();
  ~Worker();
  void post(std::function<void()> task);

private:
  void run();

  std::mutex _mutex;
  std::condition_variable _changed;
  std::deque<std::function<void()>> _tasks;
  bool _stopping = false;
  std::thread _thread; // last: it uses the members above
};

/** Your platform code, which may call Kotlin or Objective-C. Returns the keys as a JSON array. */
using ReadKeys = std::function<std::string()>;

class Debugging {
public:
  /** Null if `api` is null or too old, or the domain name is taken. */
  static std::unique_ptr<Debugging> start(const nd_api_v1* api, ReadKeys readKeys);
  /** Removes what `start` registered. Never destroy it from a debugger callback. */
  ~Debugging();

private:
  Debugging(const nd_api_v1* api, ReadKeys readKeys);

  static void handle(void* user, const char* method, const char* params, nd_reply_fn reply, void* replyContext);
  static void onRefresh(void* user, const char* event, const char* params);

  const nd_api_v1* const _api;
  const ReadKeys _readKeys;
  int _subscription = -1;
  Worker _worker; // last: destroyed first, while the members above still exist
};

} // namespace acmestorage
