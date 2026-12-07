// The device-side core: domain registry, message router, enable tracking and
// pending calls (SPEC §5, §6, §8.1). Platform independent.
#pragma once

#include "Hello.hpp"
#include "RoutingThread.hpp"
#include "Transport.hpp"
#include "Types.hpp"

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

/** Every method is safe to call from any thread. */
class Core {
public:
  struct Options {
    RoutingThread::Clock clock;
    std::function<void(const std::string&)> log;
  };
  using Connector = std::function<void(const std::string& url)>;

  Core() : Core(Options{}) {}
  explicit Core(Options options);
  ~Core();

  Core(const Core&) = delete;
  Core& operator=(const Core&) = delete;

  /** The process-wide core. Safe from `+load`, in any order; never destroyed. */
  static Core& shared();

  RoutingThread& routingThread();

  // ---- Platform side ----

  /** Must be set before the first socket opens. */
  void setIdentity(Identity identity);
  /** Where log lines go; stderr until set. */
  void setLogger(std::function<void(const std::string&)> log);
  /** Must be set before the first socket opens. */
  void setLinkLayer(std::shared_ptr<LinkLayer> link);
  /** Opens a socket to a hub URL. It owns reconnects and the saved URL. */
  void setConnector(Connector connector);
  /** Asks the connector for a socket; ignored when already connected to `url`. */
  void connect(const std::string& url);

  /**
   * A socket to `url` is open. Sends `Device.hello`. Returns the connection to
   * pass to the other `transport…` methods, or 0 if there is no identity yet.
   */
  uint64_t transportOpened(std::shared_ptr<Transport> transport, const std::string& url);
  void transportText(uint64_t connection, std::string text);
  void transportBinary(uint64_t connection, std::vector<uint8_t> frame);
  /** Calls for an older connection are ignored. */
  void transportClosed(uint64_t connection);

  // ---- Native domains ----

  /**
   * False if the name is taken, invalid, or `Device`, `Target` or `Hub`, or the
   * version is negative. Announced with `Device.domainAdded`.
   */
  bool registerDomain(const std::string& name, int version, Handler handler);
  /** False if there is no native domain of this name. Announced with `Device.domainRemoved`. */
  bool unregisterDomain(const std::string& name);
  /** False if the event was dropped. */
  bool emit(const std::string& domain, const std::string& event, const std::optional<std::string>& params,
            const std::vector<std::string>& channels = {});
  /** Returns a subscription id, or -1 for an invalid event name or when the ids run out. */
  int subscribe(const std::string& event, EventListener listener);
  bool unsubscribe(int subscription);
  /** Calls a method here, on the hub or on a tool. `completion` runs once, on the routing thread. */
  void call(const std::string& method, const std::optional<std::string>& params, Completion completion);
  bool isEnabled(const std::string& domain);
  /** One listener per domain, registered or not; an empty one removes it. */
  void setEnabledListener(const std::string& domain, EnabledListener listener);

  // ---- JS domains (implemented with JSI by the DebugSession HybridObject) ----

  /** A JS runtime started. Returns its generation and sends `Target.created`. */
  int runtimeCreated();
  /**
   * The runtime is ending. Never calls into JS. Once it returns, none of the
   * runtime's handlers or listeners is running or will run. Sends
   * `Device.domainRemoved` for each domain it still owns, then `Target.destroyed`.
   */
  void runtimeDestroyed(int generation);
  /**
   * False if the name is taken, reserved or invalid, the version is negative or
   * the runtime is gone. A name owned by an older runtime moves to this one.
   * Announced with `Device.domainAdded`.
   */
  bool registerJsDomain(int generation, const std::string& name, int version, Handler handler);
  /** Like `emit`; dropped once the runtime is gone. */
  bool emitFromRuntime(int generation, const std::string& domain, const std::string& event,
                       const std::optional<std::string>& params);
  /** Like `setEnabledListener`, removed with the runtime. */
  void setJsEnabledListener(int generation, const std::string& domain, EnabledListener listener);

private:
  struct Impl;
  std::shared_ptr<Impl> _impl;
};

/** `[A-Z][A-Za-z0-9]*` */
bool isValidDomainName(const std::string& name);
/** The names of SPEC §5.3, which third parties and JS cannot take. */
bool isReservedDomainName(const std::string& name);

} // namespace nitrodebugger
