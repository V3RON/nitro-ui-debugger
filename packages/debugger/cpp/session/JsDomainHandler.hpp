#pragma once

#include <NitroModules/Callback.hpp>
#include <NitroModules/Dispatcher.hpp>
#include <NitroModules/JSIConverter.hpp>
#include <jsi/jsi.h>
#include <memory>
#include <string>

namespace margelo::nitro::app::nitrodebugger {

struct JsDomainHandler {
  Callback<std::string(const std::string&, const std::string&)> function;
  std::weak_ptr<Dispatcher> dispatcher;
};

}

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

}
