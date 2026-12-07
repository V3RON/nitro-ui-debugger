// The `NativeDomainHandler` custom type of DebugSession.nitro.ts. It is Nitro's
// usual escaping callback plus the dispatcher of its runtime, which
// `Callback::callAsync` hides: the session makes the hop itself, so that it can
// surround the synchronous call (`sendBlob`, D-9).
#pragma once

#include <NitroModules/Callback.hpp>
#include <NitroModules/Dispatcher.hpp>
#include <NitroModules/JSIConverter.hpp>
#include <jsi/jsi.h>
#include <memory>
#include <string>

namespace margelo::nitro::app::nitrodebugger {

struct JsDomainHandler {
  /** Safe to copy and destroy on any thread, as every Nitro Callback is. */
  Callback<std::string(const std::string& /* method */, const std::string& /* params */)> function;
  /** Weak, as in Callback: native code must not keep a dead runtime's dispatcher alive. */
  std::weak_ptr<Dispatcher> dispatcher;
};

} // namespace margelo::nitro::app::nitrodebugger

namespace margelo::nitro {

template <>
struct JSIConverter<app::nitrodebugger::JsDomainHandler> final {
  using Function = Callback<std::string(const std::string&, const std::string&)>;

  static inline app::nitrodebugger::JsDomainHandler fromJSI(jsi::Runtime& runtime, const jsi::Value& value) {
    return {JSIConverter<Function>::fromJSI(runtime, value), Dispatcher::getRuntimeGlobalDispatcher(runtime)};
  }

  static inline bool canConvert(jsi::Runtime& runtime, const jsi::Value& value) {
    return JSIConverter<Function>::canConvert(runtime, value);
  }
};

} // namespace margelo::nitro
