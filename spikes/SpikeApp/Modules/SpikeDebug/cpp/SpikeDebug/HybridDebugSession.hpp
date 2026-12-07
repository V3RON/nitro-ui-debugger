#pragma once

#include <SpikeDebug/HybridDebugSessionSpec.hpp>

namespace margelo::nitro::app::spikedebug {

class HybridDebugSession final : public HybridDebugSessionSpec {
public:
  HybridDebugSession();
  ~HybridDebugSession() override;

  double getGeneration() override;
  void registerDomain(const std::string& name, const Callback<std::string(const std::string&, const std::string&)>& handler) override;
  void sendBlob(const ArrayBuffer& data) override;

  static std::string state();
  static void connect(const std::string& url);

private:
  int _generation;
};

} // namespace margelo::nitro::app::spikedebug
