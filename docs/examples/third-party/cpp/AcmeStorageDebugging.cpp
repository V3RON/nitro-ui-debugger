#include "AcmeStorageDebugging.hpp"

#include <cstddef>
#include <cstring>
#include <exception>
#include <utility>

namespace acmestorage {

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
  constexpr size_t needed = offsetof(nd_api_v1, is_enabled) + sizeof(nd_api_v1::is_enabled);
  if (api == nullptr || api->version < 1 || api->size < needed) return nullptr;

  std::unique_ptr<Debugging> self(new Debugging(api, std::move(readKeys)));
  if (api->register_domain(kDomain, handle, self.get()) != 0) return nullptr;
  self->_subscription = api->subscribe("AcmeStorage.refresh", onRefresh, self.get());
  return self;
}

Debugging::~Debugging() {
  if (_subscription < 0) return;
  _api->unsubscribe(_subscription);
  _api->unregister_domain(kDomain);
}

void Debugging::handle(void* user, const char* method, const char*, nd_reply_fn reply, void* replyContext) {
  auto* self = static_cast<Debugging*>(user);
  if (std::strcmp(method, "AcmeStorage.keys") != 0) {
    const std::string error = std::string("MethodNotFound: no method ") + method;
    reply(replyContext, nullptr, error.c_str());
    return;
  }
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
    if (self->_api->is_enabled(kDomain) == 0) return;
    const std::string params = "{\"keys\":" + self->_readKeys() + "}";
    self->_api->emit(kDomain, "changed", params.c_str());
  });
}

}
