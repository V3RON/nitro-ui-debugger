#include "AcmeStorageDebugging.hpp"

#include <cstddef>
#include <cstring>
#include <exception>
#include <utility>

namespace acmestorage {

// A real module names its domain with a vendor prefix, so it can't collide with another module's.
static constexpr const char* kDomain = "AcmeStorage";

Worker::Worker() : _thread([this] { run(); }) {}

Worker::~Worker() {
  {
    std::lock_guard lock(_mutex);
    _stopping = true;
  }
  _changed.notify_one();
  _thread.join();
}

void Worker::post(std::function<void()> task) {
  {
    std::lock_guard lock(_mutex);
    _tasks.push_back(std::move(task));
  }
  _changed.notify_one();
}

void Worker::run() {
  // On Android, attach this thread to the JVM here before it calls into Java.
  std::unique_lock lock(_mutex);
  while (true) {
    _changed.wait(lock, [this] { return _stopping || !_tasks.empty(); });
    if (_tasks.empty()) return;
    const std::function<void()> task = std::move(_tasks.front());
    _tasks.pop_front();
    lock.unlock();
    task();
    lock.lock();
  }
}

Debugging::Debugging(const nd_api_v1* api, ReadKeys readKeys) : _api(api), _readKeys(std::move(readKeys)) {}

std::unique_ptr<Debugging> Debugging::start(const nd_api_v1* api, ReadKeys readKeys) {
  // The last field this file uses is `is_enabled`. Check the size before reading any of them.
  constexpr size_t needed = offsetof(nd_api_v1, is_enabled) + sizeof(nd_api_v1::is_enabled);
  if (api == nullptr || api->version < 1 || api->size < needed) return nullptr;

  std::unique_ptr<Debugging> self(new Debugging(api, std::move(readKeys)));
  if (api->register_domain(kDomain, handle, self.get()) != 0) return nullptr;
  // Tools can send events to a device. This one asks for a fresh list.
  self->_subscription = api->subscribe("AcmeStorage.refresh", onRefresh, self.get());
  return self;
}

Debugging::~Debugging() {
  // Nothing to undo if `start` gave up: `_subscription` is still -1.
  if (_subscription < 0) return;
  // When these return, the callback they removed is not running and will not run again.
  _api->unsubscribe(_subscription);
  _api->unregister_domain(kDomain);
  // `_worker` goes next. It finishes what is queued, so every request still gets its reply.
}

// Runs on the debugger's routing thread: copy what you need, hand over, return.
void Debugging::handle(void* user, const char* method, const char*, nd_reply_fn reply, void* replyContext) {
  auto* self = static_cast<Debugging*>(user);
  if (std::strcmp(method, "AcmeStorage.keys") != 0) {
    const std::string error = std::string("MethodNotFound: no method ") + method;
    reply(replyContext, nullptr, error.c_str());
    return;
  }
  // `method` and `params` die when this returns. `reply` and `replyContext` live until you reply.
  self->_worker.post([self, reply, replyContext] {
    try {
      const std::string result = "{\"keys\":" + self->_readKeys() + "}";
      reply(replyContext, result.c_str(), nullptr);
    } catch (const std::exception& error) {
      reply(replyContext, nullptr, error.what());
    }
  });
}

void Debugging::onRefresh(void* user, const char*, const char*) {
  auto* self = static_cast<Debugging*>(user);
  self->_worker.post([self] {
    // Don't do the work when no tool is listening.
    if (self->_api->is_enabled(kDomain) == 0) return;
    const std::string params = "{\"keys\":" + self->_readKeys() + "}";
    self->_api->emit(kDomain, "changed", params.c_str());
  });
}

} // namespace acmestorage
