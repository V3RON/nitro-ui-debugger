#include "nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "Core.hpp"

#include "Json.hpp"

#include <algorithm>
#include <climits>
#include <cstdio>
#include <exception>
#include <map>
#include <mutex>
#include <random>
#include <set>
#include <utility>

namespace nitrodebugger {
namespace {

/**
 * A callback that can be removed from any thread. `kill` returns only when the
 * callback is not running elsewhere, which is what lets its owner free the data
 * behind it. Recursive, so a callback may remove itself.
 */
template <typename Function>
class Slot {
public:
  explicit Slot(Function function) : _function(std::make_shared<Function>(std::move(function))) {}

  template <typename... Arguments>
  bool invoke(Arguments&&... arguments) {
    std::lock_guard lock(_mutex);
    // Declared after the lock: if `kill` ran inside the call, the function is released before unlocking.
    const std::shared_ptr<Function> function = _function;
    if (!function) return false;
    (*function)(std::forward<Arguments>(arguments)...);
    return true;
  }

  void kill() {
    std::shared_ptr<Function> released;
    {
      std::lock_guard lock(_mutex);
      released.swap(_function);
    }
  }

private:
  std::recursive_mutex _mutex;
  std::shared_ptr<Function> _function;
};

template <typename Function>
using SlotPtr = std::shared_ptr<Slot<Function>>;

template <typename Function>
SlotPtr<Function> makeSlot(Function function) {
  return std::make_shared<Slot<Function>>(std::move(function));
}

struct Domain {
  int version = 1;
  int generation = 0; // 0 for a native domain, otherwise the JS runtime
  SlotPtr<Handler> handler;
};

struct Subscription {
  std::string event;
  SlotPtr<EventListener> listener;
};

struct JsEnabledListener {
  int generation = 0;
  SlotPtr<EnabledListener> listener;
};

/** A live JS runtime and every callback it ever handed over, even ones a newer runtime replaced. */
struct Runtime {
  std::vector<SlotPtr<Handler>> handlers;
  std::vector<SlotPtr<EnabledListener>> listeners;
};

/** A request from the hub that has not been answered. */
struct Incoming {
  uint64_t connection = 0;
  std::string rawId;
  int generation = 0; // of the JS domain serving it
};

/** A `call` that has not completed. */
struct Call {
  Completion completion;
  uint64_t connection = 0; // 0 for a call served on this device
  int generation = 0;
};

struct MethodName {
  std::string domain;
  std::string name;
};

/** `Domain.name`, with a valid domain name before the first dot (SPEC §5.2). */
std::optional<MethodName> splitMethod(const std::string& method) {
  const size_t dot = method.find('.');
  if (dot == std::string::npos || dot + 1 == method.size()) return std::nullopt;
  MethodName name{method.substr(0, dot), method.substr(dot + 1)};
  if (!isValidDomainName(name.domain)) return std::nullopt;
  return name;
}

/** Domains the core or the hub answer for themselves. */
bool isCoreDomain(const std::string& name) {
  return name == "Device" || name == "Target" || name == "Hub";
}

bool isEnableMethod(const std::string& name) {
  return name == "enable" || name == "disable";
}

// ---- Announcements (SPEC §5.3) ----

std::string domainAdded(const std::string& name, const Domain& domain) {
  json::Object params;
  params.string("name", name).number("version", domain.version);
  if (domain.generation != 0) params.string("target", "js").number("generation", domain.generation);
  return json::event("Device.domainAdded", params.str());
}

std::string domainRemoved(const std::string& name) {
  return json::event("Device.domainRemoved", json::Object().string("name", name).str());
}

/** `Target.created` or `Target.destroyed`. */
std::string targetEvent(const char* method, int generation) {
  return json::event(method, json::Object().string("target", "js").number("generation", generation).str());
}

std::string randomId() {
  static const char* const digits = "0123456789abcdef";
  std::random_device random;
  std::string out;
  for (int i = 0; i < 4; i++) {
    uint32_t value = random();
    for (int j = 0; j < 8; j++) {
      out += digits[value & 0xf];
      value >>= 4;
    }
  }
  return out;
}

} // namespace

bool isValidDomainName(const std::string& name) {
  const auto upper = [](char c) { return c >= 'A' && c <= 'Z'; };
  const auto alphanumeric = [&](char c) { return upper(c) || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'); };
  return !name.empty() && upper(name[0]) && std::all_of(name.begin(), name.end(), alphanumeric);
}

bool isReservedDomainName(const std::string& name) {
  return isCoreDomain(name) || name == "Log" || name == "Network" || name == "ViewTree" || name == "Screenshot";
}

struct Core::Impl : std::enable_shared_from_this<Core::Impl> {
  explicit Impl(Options options) : log(std::move(options.log)), processId(randomId()), thread(std::move(options.clock)) {}

  std::mutex mutex;
  // Everything down to `processId` is guarded by `mutex`.
  std::function<void(const std::string&)> log;
  std::optional<Identity> identity;
  Connector connector;
  std::optional<std::string> pendingUrl;
  std::shared_ptr<LinkLayer> link;

  uint64_t lastConnection = 0;
  uint64_t connection = 0; // 0 while disconnected
  std::shared_ptr<Transport> raw;
  std::shared_ptr<Transport> out;
  std::string url;
  std::string connectionId;

  std::map<std::string, Domain> domains;
  std::map<int, Subscription> subscriptions;
  int64_t nextSubscription = 1; // wider than the ids, so it can pass INT_MAX and stay there
  std::set<std::string> enabled;
  std::map<std::string, SlotPtr<EnabledListener>> enabledListeners;
  std::map<std::string, JsEnabledListener> jsEnabledListeners;

  std::map<int, Runtime> runtimes;
  int lastGeneration = 0;

  std::map<uint64_t, Incoming> incoming;
  uint64_t nextIncoming = 1;
  std::map<int64_t, Call> calls;
  int64_t nextCall = 1;

  const std::string processId;
  // Last, so that it stops before the state its tasks use goes away.
  RoutingThread thread;

  void note(const std::string& message) {
    std::function<void(const std::string&)> sink;
    {
      std::lock_guard lock(mutex);
      sink = log;
    }
    if (sink) {
      sink(message);
    } else {
      std::fprintf(stderr, "[nitro-debugger] %s\n", message.c_str());
    }
  }

  void sendLocked(std::string text) {
    if (out) out->sendText(std::move(text));
  }

  // ---- Notifications ----

  void postEnabled(const SlotPtr<EnabledListener>& slot, bool value) {
    thread.post([this, slot, value] {
      try {
        slot->invoke(value);
      } catch (const std::exception& error) {
        note(std::string("enabled listener threw: ") + error.what());
      } catch (...) {
        note("enabled listener threw");
      }
    });
  }

  void notifyEnabledLocked(const std::string& domain, bool value) {
    if (auto found = enabledListeners.find(domain); found != enabledListeners.end()) postEnabled(found->second, value);
    if (auto found = jsEnabledListeners.find(domain); found != jsEnabledListeners.end()) {
      postEnabled(found->second.listener, value);
    }
  }

  void deliverEvent(const std::string& event, const std::string& params) {
    std::vector<SlotPtr<EventListener>> matching;
    {
      std::lock_guard lock(mutex);
      for (const auto& [id, subscription] : subscriptions) {
        if (subscription.event == event) matching.push_back(subscription.listener);
      }
    }
    for (const auto& listener : matching) {
      try {
        listener->invoke(event, params);
      } catch (const std::exception& error) {
        note(std::string("event listener threw: ") + error.what());
      } catch (...) {
        note("event listener threw");
      }
    }
  }

  // ---- Connection ----

  /** Forgets the current socket and returns it. */
  std::shared_ptr<Transport> detachLocked() {
    const uint64_t closed = connection;
    if (closed == 0) return nullptr;
    connection = 0;
    std::shared_ptr<Transport> transport = std::exchange(raw, nullptr);
    out = nullptr;
    url.clear();
    connectionId.clear();
    // Their ids mean nothing on the next socket, so late replies find no entry.
    std::erase_if(incoming, [closed](const auto& entry) { return entry.second.connection == closed; });
    // The hub's subscriber counts go with the socket; it enables again after the next hello (SPEC §5.3).
    const std::set<std::string> wasEnabled = std::move(enabled);
    enabled.clear();
    for (const auto& domain : wasEnabled) notifyEnabledLocked(domain, false);
    // Posted, so replies that arrived before the close are handled first.
    thread.post([this, closed, layer = link] {
      failCalls([closed](const Call& call) { return call.connection == closed; },
                Result::failure(ErrorCode::TargetUnavailable, "disconnected before the reply"));
      if (layer) layer->disconnected(closed);
    });
    return transport;
  }

  // ---- Requests ----

  Responder incomingResponder(uint64_t ticket) {
    return [weak = weak_from_this(), ticket](Result result) {
      if (auto self = weak.lock()) self->finishIncoming(ticket, std::move(result));
    };
  }

  Responder callResponder(int64_t id) {
    return [weak = weak_from_this(), id](Result result) {
      if (auto self = weak.lock()) self->completeCall(id, std::move(result));
    };
  }

  /** The response message, replaced by an error if the result cannot be sent. */
  std::string encodeResponse(const std::string& rawId, const Result& result) {
    if (result.ok() && !json::isValid(result.json)) {
      return json::response(rawId, Result::failure(ErrorCode::Internal, "the handler returned invalid JSON"));
    }
    std::string text = json::response(rawId, result);
    if (text.size() > kMaxMessageBytes) {
      return json::response(rawId, Result::failure(ErrorCode::Internal, "the response is larger than 1 MiB"));
    }
    return text;
  }

  void finishIncoming(uint64_t ticket, Result result) {
    Incoming request;
    {
      std::lock_guard lock(mutex);
      auto found = incoming.find(ticket);
      if (found == incoming.end()) return; // answered already, or the socket or runtime is gone
      request = std::move(found->second);
      incoming.erase(found);
    }
    std::string text = encodeResponse(request.rawId, result);
    std::lock_guard lock(mutex);
    if (request.connection == connection) sendLocked(std::move(text));
  }

  void completeCall(int64_t id, Result result) {
    if (result.ok() && !json::isValid(result.json)) {
      result = Result::failure(ErrorCode::Internal, "the handler returned invalid JSON");
    }
    Completion completion;
    {
      std::lock_guard lock(mutex);
      auto found = calls.find(id);
      if (found == calls.end()) return;
      completion = std::move(found->second.completion);
      calls.erase(found);
    }
    complete(std::move(completion), std::move(result));
  }

  void complete(Completion completion, Result result) {
    if (!completion) return;
    thread.post([this, completion = std::move(completion), result = std::move(result)] {
      try {
        completion(result);
      } catch (const std::exception& error) {
        note(std::string("completion threw: ") + error.what());
      } catch (...) {
        note("completion threw");
      }
    });
  }

  template <typename Predicate>
  void failCalls(Predicate matches, const Result& result) {
    std::vector<Completion> failed;
    {
      std::lock_guard lock(mutex);
      for (auto it = calls.begin(); it != calls.end();) {
        if (matches(it->second)) {
          failed.push_back(std::move(it->second.completion));
          it = calls.erase(it);
        } else {
          ++it;
        }
      }
    }
    for (auto& completion : failed) complete(std::move(completion), result);
  }

  /** The link, if `connection` is the current socket. */
  std::shared_ptr<LinkLayer> linkFor(uint64_t from) {
    std::lock_guard lock(mutex);
    if (from == 0 || from != connection) return nullptr;
    return link;
  }

  /** Runs a registered handler. Routing thread only. */
  void invokeHandler(const SlotPtr<Handler>& slot, const Request& request, const Responder& respond) {
    try {
      if (!slot->invoke(request, respond)) {
        respond(Result::failure(ErrorCode::TargetUnavailable, "the domain was removed: " + request.method));
      }
    } catch (const std::exception& error) {
      respond(Result::failure(ErrorCode::Internal, error.what()));
    } catch (...) {
      respond(Result::failure(ErrorCode::Internal, "the handler threw"));
    }
  }

  std::vector<DomainInfo> nativeDomainsLocked() const {
    std::vector<DomainInfo> list;
    for (const auto& [name, domain] : domains) {
      if (domain.generation == 0) list.push_back(DomainInfo{name, domain.version});
    }
    return list;
  }

  /** What a new socket must hear after `hello`: every live runtime, then its domains. */
  void sendRuntimesLocked() {
    for (const auto& [generation, runtime] : runtimes) {
      sendLocked(targetEvent("Target.created", generation));
      for (const auto& [name, domain] : domains) {
        if (domain.generation == generation) sendLocked(domainAdded(name, domain));
      }
    }
  }

  // SPEC-GAP: §5.3 names `Device.state` without a shape.
  Result deviceState() {
    std::lock_guard lock(mutex);
    std::vector<std::string> list;
    for (const auto& [name, domain] : domains) {
      list.push_back(json::Object()
                         .string("name", name)
                         .number("version", domain.version)
                         .string("kind", domain.generation == 0 ? "native" : "js")
                         .str());
    }
    std::vector<std::string> on;
    for (const auto& name : enabled) on.push_back(json::quote(name));
    return Result::success(json::Object()
                               .boolean("connected", connection != 0)
                               .string("connectionId", connectionId)
                               .string("processId", processId)
                               .number("generation", lastGeneration)
                               .raw("domains", json::array(list))
                               .raw("enabled", json::array(on))
                               .number("pendingCalls", static_cast<int64_t>(calls.size()))
                               .str());
  }

  /** Enables are kept by name, registered or not: owners may come later (SPEC §5.3). */
  Result setEnabled(const std::string& domain, bool value) {
    std::lock_guard lock(mutex);
    const bool changed = value ? enabled.insert(domain).second : enabled.erase(domain) > 0;
    if (changed) notifyEnabledLocked(domain, value);
    return Result::success("{}");
  }

  /** Routing thread only. */
  void handleRequest(uint64_t from, const json::Message& message, bool tooLarge) {
    uint64_t ticket = 0;
    {
      std::lock_guard lock(mutex);
      if (from != connection) return;
      ticket = nextIncoming++;
      incoming.emplace(ticket, Incoming{from, *message.rawId, 0});
    }
    const Responder respond = incomingResponder(ticket);
    // SPEC-GAP: §5.1 only limits the size. An oversized request is refused instead of left to time out.
    if (tooLarge) return respond(Result::failure(ErrorCode::InvalidParams, "the request is larger than 1 MiB"));
    const auto method = splitMethod(*message.method);
    if (!method) return respond(Result::failure(ErrorCode::MethodNotFound, "not a Domain.method: " + *message.method));
    if (method->domain == "Device" && method->name == "state") return respond(deviceState());
    if (isCoreDomain(method->domain)) {
      return respond(Result::failure(ErrorCode::MethodNotFound, "no method " + *message.method));
    }
    if (isEnableMethod(method->name)) return respond(setEnabled(method->domain, method->name == "enable"));

    SlotPtr<Handler> slot;
    {
      std::lock_guard lock(mutex);
      if (auto found = domains.find(method->domain); found != domains.end()) {
        slot = found->second.handler;
        // Set under the same lock, so runtimeDestroyed fails this request.
        if (auto entry = incoming.find(ticket); entry != incoming.end()) {
          entry->second.generation = found->second.generation;
        }
      }
    }
    if (!slot) return respond(Result::failure(ErrorCode::TargetUnavailable, "no domain " + method->domain));
    invokeHandler(slot, Request{*message.method, message.params, message.channels, from}, respond);
  }

  /** Routing thread only. */
  void handleResponse(uint64_t from, const json::Message& message, bool tooLarge) {
    {
      std::lock_guard lock(mutex);
      auto found = calls.find(message.id);
      if (found == calls.end() || found->second.connection != from) return;
    }
    if (tooLarge) return completeCall(message.id, Result::failure(ErrorCode::Internal, "the reply is larger than 1 MiB"));
    completeCall(message.id, Result{message.result, message.error, message.channels});
  }

  /** Routing thread only. */
  void route(uint64_t from, const std::string& text) {
    const auto message = json::parseMessage(text);
    if (!message) return note("ignored a text frame that is not a message");
    const bool tooLarge = text.size() > kMaxMessageBytes;
    if (message->rawId && message->method) return handleRequest(from, *message, tooLarge);
    if (message->rawId) return handleResponse(from, *message, tooLarge);
    if (tooLarge) return note("dropped an event larger than 1 MiB: " + *message->method);
    deliverEvent(*message->method, message->params);
  }

  /** Routing thread only: the local half of `call`. */
  void serveCall(int64_t id, const Request& request, const MethodName& method) {
    const Responder respond = callResponder(id);
    SlotPtr<Handler> slot;
    {
      std::lock_guard lock(mutex);
      auto pending = calls.find(id);
      if (pending == calls.end()) return;
      if (auto found = domains.find(method.domain); found != domains.end()) {
        slot = found->second.handler;
        pending->second.generation = found->second.generation;
      }
    }
    if (!slot) return respond(Result::failure(ErrorCode::TargetUnavailable, "no domain " + method.domain));
    invokeHandler(slot, request, respond);
  }

  // ---- Registry ----

  bool registerDomain(const std::string& name, int version, int generation, Handler handler) {
    // The hub refuses a negative version, and with it the whole device.
    if (!handler || version < 0 || !isValidDomainName(name)) return false;
    if (generation == 0 ? isCoreDomain(name) : isReservedDomainName(name)) return false;
    SlotPtr<Handler> replaced;
    {
      std::lock_guard lock(mutex);
      if (generation != 0 && !runtimes.contains(generation)) return false;
      auto found = domains.find(name);
      if (found != domains.end()) {
        // A new runtime may take over a name before the old one is destroyed.
        const int owner = found->second.generation;
        if (owner == 0 || generation == 0 || owner >= generation) return false;
        replaced = found->second.handler;
      }
      const auto slot = makeSlot(std::move(handler));
      const Domain& added = domains[name] = Domain{version, generation, slot};
      if (generation != 0) runtimes[generation].handlers.push_back(slot);
      // Under the lock that changes the registry, so the hub hears changes in the order they happen.
      sendLocked(domainAdded(name, added));
    }
    if (replaced) replaced->kill();
    return true;
  }

  bool emit(int generation, const std::string& domain, const std::string& event,
            const std::optional<std::string>& params, const std::vector<std::string>& channels) {
    // SPEC-GAP: `Device`, `Target` and `Hub` events change what the hub knows; only the core sends them.
    // SPEC-GAP: §5.3 "events for domains nobody enabled only if the owner asks to" is read as the owner's
    // choice (is_enabled); the core filters nothing and the hub drops events without subscribers.
    if (!isValidDomainName(domain) || isCoreDomain(domain) || event.empty()) return false;
    {
      std::lock_guard lock(mutex);
      if (connection == 0) return false;
    }
    if (params && !json::isValid(*params)) {
      note("dropped " + domain + "." + event + ": params are not valid JSON");
      return false;
    }
    std::string text = json::event(domain + "." + event, params, channels);
    if (text.size() > kMaxMessageBytes) {
      note("dropped " + domain + "." + event + ": larger than 1 MiB");
      return false;
    }
    std::lock_guard lock(mutex);
    if (connection == 0 || (generation != 0 && !runtimes.contains(generation))) return false;
    sendLocked(std::move(text));
    return true;
  }
};

Core::Core(Options options) : _impl(std::make_shared<Impl>(std::move(options))) {}

Core::~Core() {
  _impl->thread.stop();
  std::shared_ptr<LinkLayer> link;
  {
    std::lock_guard lock(_impl->mutex);
    link = _impl->link;
  }
  if (link) link->shutdown();
}

Core& Core::shared() {
  static Core* const instance = new Core();
  return *instance;
}

RoutingThread& Core::routingThread() {
  return _impl->thread;
}

void Core::setIdentity(Identity identity) {
  std::lock_guard lock(_impl->mutex);
  _impl->identity = std::move(identity);
}

void Core::setLogger(std::function<void(const std::string&)> log) {
  std::lock_guard lock(_impl->mutex);
  _impl->log = std::move(log);
}

void Core::log(const std::string& message) {
  _impl->note(message);
}

void Core::setLinkLayer(std::shared_ptr<LinkLayer> link) {
  std::lock_guard lock(_impl->mutex);
  _impl->link = std::move(link);
}

void Core::setConnector(Connector connector) {
  std::optional<std::string> url;
  {
    std::lock_guard lock(_impl->mutex);
    _impl->connector = connector;
    if (connector) url.swap(_impl->pendingUrl);
  }
  if (url) connector(*url);
}

void Core::connect(const std::string& url) {
  Connector connector;
  {
    std::lock_guard lock(_impl->mutex);
    if (_impl->connection != 0 && _impl->url == url) return;
    connector = _impl->connector;
    if (!connector) _impl->pendingUrl = url;
  }
  if (connector) connector(url);
}

uint64_t Core::transportOpened(std::shared_ptr<Transport> transport, const std::string& url) {
  Impl& impl = *_impl;
  if (!transport) return 0;
  uint64_t connection = 0;
  std::shared_ptr<LinkLayer> link;
  {
    std::lock_guard lock(impl.mutex);
    if (impl.identity) {
      connection = ++impl.lastConnection;
      link = impl.link;
    }
  }
  if (connection == 0) {
    impl.note("closed a socket that opened before the identity was set");
    transport->close(1011, "no identity");
    return 0;
  }
  std::shared_ptr<Transport> out = link ? link->connected(connection, transport) : transport;
  std::shared_ptr<Transport> previous;
  {
    // hello goes out under the lock that publishes the connection, so nothing can precede it.
    std::lock_guard lock(impl.mutex);
    previous = impl.detachLocked();
    impl.connection = connection;
    impl.raw = std::move(transport);
    impl.out = std::move(out);
    impl.url = url;
    impl.connectionId = randomId();
    impl.sendLocked(buildHello(impl.connectionId, impl.processId, *impl.identity, impl.nativeDomainsLocked()));
    impl.sendRuntimesLocked();
  }
  if (previous) previous->close(1000, "replaced");
  return connection;
}

void Core::transportText(uint64_t connection, std::string text) {
  Impl& impl = *_impl;
  std::shared_ptr<Transport> tooBig;
  {
    std::lock_guard lock(impl.mutex);
    if (connection == 0 || connection != impl.connection) return;
    if (text.size() > kMaxFrameBytes) tooBig = impl.detachLocked();
  }
  if (tooBig) return tooBig->close(1009, "message too big");
  impl.thread.post([&impl, connection, text = std::move(text)] { impl.route(connection, text); });
}

void Core::transportBinary(uint64_t connection, std::vector<uint8_t> frame) {
  Impl& impl = *_impl;
  std::shared_ptr<Transport> tooBig;
  std::shared_ptr<LinkLayer> link;
  {
    std::lock_guard lock(impl.mutex);
    if (connection == 0 || connection != impl.connection) return;
    if (frame.size() > kMaxFrameBytes) {
      tooBig = impl.detachLocked();
    } else {
      link = impl.link;
    }
  }
  if (tooBig) return tooBig->close(1009, "message too big");
  if (!link) return;
  impl.thread.post([link, connection, frame = std::move(frame)]() mutable { link->binary(connection, std::move(frame)); });
}

void Core::transportClosed(uint64_t connection) {
  std::shared_ptr<Transport> released;
  {
    std::lock_guard lock(_impl->mutex);
    if (connection == 0 || connection != _impl->connection) return;
    released = _impl->detachLocked();
  }
}

void Core::transportPong(uint64_t connection, std::optional<std::string> payload) {
  const auto link = _impl->linkFor(connection);
  if (!link) return;
  _impl->thread.post([link, connection, payload = std::move(payload)]() mutable {
    link->pong(connection, std::move(payload));
  });
}

std::shared_ptr<Channel> Core::openChannel(const Request& request) {
  const auto link = _impl->linkFor(request.connection);
  return link ? link->openChannel(request.connection) : nullptr;
}

std::shared_ptr<Channel> Core::acceptChannel(const Request& request, const std::string& id) {
  const auto link = _impl->linkFor(request.connection);
  return link ? link->acceptChannel(request.connection, id) : nullptr;
}

std::optional<std::string> Core::sendBlob(const Request& request, std::vector<uint8_t> bytes) {
  const auto channel = openChannel(request);
  if (!channel) return std::nullopt;
  channel->write(std::move(bytes));
  channel->end();
  channel->stop();
  return channel->id();
}

bool Core::registerDomain(const std::string& name, int version, Handler handler) {
  return _impl->registerDomain(name, version, 0, std::move(handler));
}

bool Core::unregisterDomain(const std::string& name) {
  SlotPtr<Handler> removed;
  {
    std::lock_guard lock(_impl->mutex);
    auto found = _impl->domains.find(name);
    if (found == _impl->domains.end() || found->second.generation != 0) return false;
    removed = found->second.handler;
    _impl->domains.erase(found);
    _impl->sendLocked(domainRemoved(name));
  }
  removed->kill();
  return true;
}

bool Core::emit(const std::string& domain, const std::string& event, const std::optional<std::string>& params,
                const std::vector<std::string>& channels) {
  return _impl->emit(0, domain, event, params, channels);
}

int Core::subscribe(const std::string& event, EventListener listener) {
  // SPEC-GAP: subscribers get events from the hub, as in the spike, not those other modules emit here.
  if (!listener || !splitMethod(event)) return -1;
  std::lock_guard lock(_impl->mutex);
  if (_impl->nextSubscription > INT_MAX) return -1;
  const int id = static_cast<int>(_impl->nextSubscription++);
  _impl->subscriptions.emplace(id, Subscription{event, makeSlot(std::move(listener))});
  return id;
}

bool Core::unsubscribe(int subscription) {
  SlotPtr<EventListener> removed;
  {
    std::lock_guard lock(_impl->mutex);
    auto found = _impl->subscriptions.find(subscription);
    if (found == _impl->subscriptions.end()) return false;
    removed = found->second.listener;
    _impl->subscriptions.erase(found);
  }
  removed->kill();
  return true;
}

void Core::call(const std::string& method, const std::optional<std::string>& params, Completion completion) {
  Impl& impl = *_impl;
  const auto name = splitMethod(method);
  if (!name) {
    return impl.complete(std::move(completion),
                         Result::failure(ErrorCode::MethodNotFound, "not a Domain.method: " + method));
  }
  if (params && !json::isValid(*params)) {
    return impl.complete(std::move(completion), Result::failure(ErrorCode::InvalidParams, "params are not valid JSON"));
  }
  if (name->domain == "Device") {
    if (name->name == "state") return impl.complete(std::move(completion), impl.deviceState());
    return impl.complete(std::move(completion), Result::failure(ErrorCode::MethodNotFound, "no method " + method));
  }

  std::unique_lock lock(impl.mutex);
  const bool local = impl.domains.contains(name->domain);
  // SPEC-GAP: enables are counted by the hub, so another module on this device cannot change them.
  if (local && isEnableMethod(name->name)) {
    lock.unlock();
    return impl.complete(std::move(completion),
                         Result::failure(ErrorCode::MethodNotFound, "only tools can " + name->name + " a domain"));
  }
  const int64_t id = impl.nextCall++;
  if (local) {
    impl.calls.emplace(id, Call{std::move(completion), 0, 0});
    Request request{method, params.value_or("null"), {}, 0};
    impl.thread.post([&impl, id, request = std::move(request), name = *name] { impl.serveCall(id, request, name); });
  } else {
    if (impl.connection == 0) {
      lock.unlock();
      return impl.complete(std::move(completion), Result::failure(ErrorCode::TargetUnavailable, "not connected"));
    }
    std::string text = json::request(id, method, params);
    if (text.size() > kMaxMessageBytes) {
      lock.unlock();
      return impl.complete(std::move(completion),
                           Result::failure(ErrorCode::InvalidParams, "the request is larger than 1 MiB"));
    }
    impl.calls.emplace(id, Call{std::move(completion), impl.connection, 0});
    impl.sendLocked(std::move(text));
  }
  impl.thread.postAfter(kCallTimeout, [&impl, id, method] {
    impl.completeCall(id, Result::failure(ErrorCode::Timeout, method + " got no reply within 10 s"));
  });
}

bool Core::isEnabled(const std::string& domain) {
  std::lock_guard lock(_impl->mutex);
  return _impl->enabled.contains(domain);
}

void Core::setEnabledListener(const std::string& domain, EnabledListener listener) {
  SlotPtr<EnabledListener> replaced;
  {
    std::lock_guard lock(_impl->mutex);
    if (auto found = _impl->enabledListeners.find(domain); found != _impl->enabledListeners.end()) {
      replaced = found->second;
      _impl->enabledListeners.erase(found);
    }
    if (listener) {
      auto slot = makeSlot(std::move(listener));
      _impl->enabledListeners.emplace(domain, slot);
      // A late listener is told the current state (SPEC §5.3).
      if (_impl->enabled.contains(domain)) _impl->postEnabled(slot, true);
    }
  }
  if (replaced) replaced->kill();
}

int Core::runtimeCreated() {
  std::lock_guard lock(_impl->mutex);
  const int generation = ++_impl->lastGeneration;
  _impl->runtimes.emplace(generation, Runtime{});
  _impl->sendLocked(targetEvent("Target.created", generation));
  return generation;
}

void Core::runtimeDestroyed(int generation) {
  Impl& impl = *_impl;
  Runtime dying;
  uint64_t toldOn = 0; // the socket that heard the domains leave
  {
    std::lock_guard lock(impl.mutex);
    auto found = impl.runtimes.find(generation);
    if (found == impl.runtimes.end()) return;
    dying = std::move(found->second);
    impl.runtimes.erase(found);
    toldOn = impl.connection;
    // Announced now, not after the wait below: a newer runtime may register the same name meanwhile,
    // and its domainAdded must come second. Names that already moved to a newer runtime stay.
    for (auto it = impl.domains.begin(); it != impl.domains.end();) {
      if (it->second.generation == generation) {
        impl.sendLocked(domainRemoved(it->first));
        it = impl.domains.erase(it);
      } else {
        ++it;
      }
    }
    std::erase_if(impl.jsEnabledListeners,
                  [generation](const auto& entry) { return entry.second.generation == generation; });
  }
  // First of all, drop the callbacks into the dying runtime.
  for (const auto& handler : dying.handlers) handler->kill();
  for (const auto& listener : dying.listeners) listener->kill();

  const Result gone = Result::failure(ErrorCode::TargetUnavailable, "the JS runtime was destroyed");
  {
    std::lock_guard lock(impl.mutex);
    for (auto it = impl.incoming.begin(); it != impl.incoming.end();) {
      if (it->second.generation == generation) {
        if (it->second.connection == impl.connection) impl.sendLocked(json::response(it->second.rawId, gone));
        it = impl.incoming.erase(it);
      } else {
        ++it;
      }
    }
    // A socket opened since then never heard of this runtime.
    if (impl.connection == toldOn) impl.sendLocked(targetEvent("Target.destroyed", generation));
  }
  impl.failCalls([generation](const Call& call) { return call.generation == generation; }, gone);
}

bool Core::registerJsDomain(int generation, const std::string& name, int version, Handler handler) {
  if (generation <= 0) return false;
  return _impl->registerDomain(name, version, generation, std::move(handler));
}

bool Core::emitFromRuntime(int generation, const std::string& domain, const std::string& event,
                           const std::optional<std::string>& params) {
  if (generation <= 0) return false;
  return _impl->emit(generation, domain, event, params, {});
}

void Core::setJsEnabledListener(int generation, const std::string& domain, EnabledListener listener) {
  SlotPtr<EnabledListener> replaced;
  {
    std::lock_guard lock(_impl->mutex);
    if (!_impl->runtimes.contains(generation)) return;
    if (auto found = _impl->jsEnabledListeners.find(domain); found != _impl->jsEnabledListeners.end()) {
      // An older runtime may not take a name's listener from a newer one, as with registerJsDomain.
      if (found->second.generation > generation) return;
      replaced = found->second.listener;
      _impl->jsEnabledListeners.erase(found);
    }
    if (listener) {
      auto slot = makeSlot(std::move(listener));
      _impl->jsEnabledListeners.emplace(domain, JsEnabledListener{generation, slot});
      _impl->runtimes[generation].listeners.push_back(slot);
      if (_impl->enabled.contains(domain)) _impl->postEnabled(slot, true);
    }
  }
  if (replaced) replaced->kill();
}

} // namespace nitrodebugger

#endif
