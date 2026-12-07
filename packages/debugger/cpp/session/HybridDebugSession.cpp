// Compiled in every configuration, because the generated bindings refer to it.
// Only the Debug half touches the core.
#include "HybridDebugSession.hpp"

#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED
#include "JsSession.hpp"
#endif

#include <stdexcept>
#include <utility>

namespace margelo::nitro::app::nitrodebugger {

#if NITRO_DEBUGGER_ENABLED

HybridDebugSession::HybridDebugSession()
    : _session(std::make_shared<::nitrodebugger::JsSession>(
          ::nitrodebugger::Core::shared(), ::nitrodebugger::makeBlobSink(::nitrodebugger::Core::shared()))) {}

double HybridDebugSession::getGeneration() {
  return _session->generation();
}

void HybridDebugSession::registerDomain(const std::string& name, JsDomainHandler handler) {
  ::nitrodebugger::JsHandler js;
  js.post = [dispatcher = std::move(handler.dispatcher)](std::function<void()> task) {
    const auto alive = dispatcher.lock();
    if (!alive) return false;
    alive->runAsync(std::move(task));
    return true;
  };
  js.call = [function = std::move(handler.function)](const std::string& method, const std::string& params) {
    try {
      return function.callSync(method, params);
    } catch (const jsi::JSError& error) {
      // A JSError holds a JS value; keep only the message, without the stack `what()` appends.
      throw std::runtime_error(error.getMessage());
    }
  };
  _session->registerDomain(name, std::move(js));
}

void HybridDebugSession::emit(const std::string& domain, const std::string& event, const std::string& json) {
  _session->emit(domain, event, json);
}

double HybridDebugSession::sendBlob(const ArrayBuffer& data) {
  return _session->sendBlob(data.data(), data.size());
}

void HybridDebugSession::setEnabledListener(const std::string& domain, const Callback<void(bool)>& listener) {
  // Calling a void Callback only schedules it on its runtime's thread.
  _session->setEnabledListener(domain, [listener](bool enabled) { listener.callAndForget(enabled); });
}

void HybridDebugSession::connect(const std::string& url) {
  ::nitrodebugger::Core::shared().connect(url);
}

std::string HybridDebugSession::state() {
  return ::nitrodebugger::coreState(::nitrodebugger::Core::shared());
}

#else

HybridDebugSession::HybridDebugSession() = default;

double HybridDebugSession::getGeneration() {
  return 0;
}

void HybridDebugSession::registerDomain(const std::string&, JsDomainHandler) {}

void HybridDebugSession::emit(const std::string&, const std::string&, const std::string&) {}

double HybridDebugSession::sendBlob(const ArrayBuffer&) {
  return -1;
}

void HybridDebugSession::setEnabledListener(const std::string&, const Callback<void(bool)>&) {}

void HybridDebugSession::connect(const std::string&) {}

std::string HybridDebugSession::state() {
  return "null";
}

#endif

} // namespace margelo::nitro::app::nitrodebugger
