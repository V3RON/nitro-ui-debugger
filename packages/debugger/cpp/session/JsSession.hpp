#pragma once

#include "BlobSink.hpp"
#include "core/Core.hpp"

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace nitrodebugger {

struct JsHandler {
  std::function<bool(std::function<void()> task)> post;
  std::function<std::string(const std::string& method, const std::string& params)> call;
};

class JsSession {
public:
  static constexpr size_t kMaxBlobsPerReply = 64;

  JsSession(Core& core, std::shared_ptr<BlobSink> blobs);
  ~JsSession();

  JsSession(const JsSession&) = delete;
  JsSession& operator=(const JsSession&) = delete;

  int generation() const { return _generation; }

  void registerDomain(const std::string& name, JsHandler handler);
  void emit(const std::string& domain, const std::string& event, const std::string& json);
  int sendBlob(const uint8_t* data, size_t size);
  void setEnabledListener(const std::string& domain, EnabledListener listener);

private:
  struct State;

  Core& _core;
  const std::shared_ptr<State> _state;
  const int _generation;
};

std::string coreState(Core& core, std::chrono::milliseconds timeout = std::chrono::seconds(1));

}
