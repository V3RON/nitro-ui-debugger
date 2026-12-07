// `DebugSession` (src/DebugSession.nitro.ts). In Release it exists and does
// nothing (SPEC §9): `generation` is 0, `sendBlob` returns -1, `state` is `null`.
#pragma once

#include <NitroDebugger/HybridDebugSessionSpec.hpp>

#include <memory>
#include <string>

namespace nitrodebugger {
class JsSession;
}

namespace margelo::nitro::app::nitrodebugger {

class HybridDebugSession final : public HybridDebugSessionSpec {
public:
  HybridDebugSession();
  // The implicit destructor releases `_session`, which ends the runtime. It runs
  // on any thread when the runtime is torn down, and never calls into JS (SPEC §6.3).

  double getGeneration() override;
  void registerDomain(const std::string& name, JsDomainHandler handler) override;
  void emit(const std::string& domain, const std::string& event, const std::string& json) override;
  double sendBlob(const ArrayBuffer& data) override;
  void setEnabledListener(const std::string& domain, const Callback<void(bool)>& listener) override;

  static void connect(const std::string& url);
  static std::string state();

private:
  // Null in Release. Declared in every configuration, so that the class has one
  // layout whatever each translation unit was compiled with.
  std::shared_ptr<::nitrodebugger::JsSession> _session;
};

} // namespace margelo::nitro::app::nitrodebugger
