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

  static Core& shared();

  RoutingThread& routingThread();

  void setIdentity(Identity identity);
  void setLogger(std::function<void(const std::string&)> log);
  void log(const std::string& message);
  void setLinkLayer(std::shared_ptr<LinkLayer> link);
  void setConnector(Connector connector);
  void connect(const std::string& url);

  uint64_t transportOpened(std::shared_ptr<Transport> transport, const std::string& url);
  void transportText(uint64_t connection, std::string text);
  void transportBinary(uint64_t connection, std::vector<uint8_t> frame);
  void transportPong(uint64_t connection, std::optional<std::string> payload = std::nullopt);
  void transportClosed(uint64_t connection);

  std::shared_ptr<Channel> openChannel(const Request& request);
  std::shared_ptr<Channel> acceptChannel(const Request& request, const std::string& id);
  std::optional<std::string> sendBlob(const Request& request, std::vector<uint8_t> bytes);

  bool registerDomain(const std::string& name, int version, Handler handler);
  bool unregisterDomain(const std::string& name);
  bool emit(const std::string& domain, const std::string& event, const std::optional<std::string>& params,
            const std::vector<std::string>& channels = {});
  int subscribe(const std::string& event, EventListener listener);
  bool unsubscribe(int subscription);
  void call(const std::string& method, const std::optional<std::string>& params, Completion completion);
  bool isEnabled(const std::string& domain);
  void setEnabledListener(const std::string& domain, EnabledListener listener);

  int runtimeCreated();
  void runtimeDestroyed(int generation);
  bool registerJsDomain(int generation, const std::string& name, int version, Handler handler);
  bool emitFromRuntime(int generation, const std::string& domain, const std::string& event,
                       const std::optional<std::string>& params);
  void setJsEnabledListener(int generation, const std::string& domain, EnabledListener listener);

private:
  struct Impl;
  std::shared_ptr<Impl> _impl;
};

bool isValidDomainName(const std::string& name);
bool isReservedDomainName(const std::string& name);

}
