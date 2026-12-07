#include <SpikeDebug/DebugCore.hpp>
#include <SpikeDebug/HybridDebugSession.hpp>

namespace margelo::nitro::app::spikedebug {

HybridDebugSession::HybridDebugSession() : _generation(::spikedebug::runtimeCreated()) {}

// Runs when the JS object is collected or its runtime is destroyed. Must not call into JS.
HybridDebugSession::~HybridDebugSession() {
  ::spikedebug::runtimeDestroyed(_generation);
}

double HybridDebugSession::getGeneration() {
  return _generation;
}

void HybridDebugSession::registerDomain(const std::string& name, const Callback<std::string(const std::string&, const std::string&)>& handler) {
  ::spikedebug::registerJsDomain(_generation, name, [handler, name](const std::string& method, const std::string& params, ::spikedebug::Reply reply) {
    // Called on the socket thread; callAsync hops to the JS thread through Nitro's Dispatcher.
    auto promise = handler.callAsync(std::string(method), std::string(params));
    promise.addOnResolvedListener([reply](const std::string& result) {
      ::spikedebug::log("JS domain resolved");
      reply(result, "");
    });
    promise.addOnRejectedListener([reply](const std::exception_ptr& error) {
      std::string message = "JS handler failed";
      try { if (error) std::rethrow_exception(error); } catch (const std::exception& e) { message = e.what(); } catch (...) {}
      reply("", message);
    });
  });
}

void HybridDebugSession::sendBlob(const ArrayBuffer& data) {
  ::spikedebug::sendBlob(_generation, data.data(), data.size());
}

std::string HybridDebugSession::state() {
  return ::spikedebug::stateJSON();
}

void HybridDebugSession::connect(const std::string& url) {
  ::spikedebug::connect(url);
}

} // namespace margelo::nitro::app::spikedebug
