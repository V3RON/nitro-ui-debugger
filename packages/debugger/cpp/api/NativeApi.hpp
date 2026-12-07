#pragma once

#include "core/Core.hpp"
#include "session/BlobSink.hpp"

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

class NativeApi {
public:
  using Handler = std::function<void(const std::string& method, const std::string& params, uint64_t reply)>;

  NativeApi(Core& core, std::shared_ptr<BlobSink> blobs);

  static NativeApi& shared();

  bool registerDomain(const std::string& name, Handler handler);
  bool unregisterDomain(const std::string& name);
  void emit(const std::string& domain, const std::string& event, const std::optional<std::string>& params);
  bool isEnabled(const std::string& domain);
  void setEnabledListener(const std::string& domain, EnabledListener listener);

  int addBlob(uint64_t reply, std::vector<uint8_t> bytes);
  void succeed(uint64_t reply, std::string json);
  void fail(uint64_t reply, const std::string& message);

private:
  struct State;
  Core& _core;
  const std::shared_ptr<BlobSink> _blobs;
  const std::shared_ptr<State> _state;
};

}
