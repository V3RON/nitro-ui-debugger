// What the Swift API (ios/NitroDebug.swift) and the Kotlin API (NitroDebug.kt) share: native domains
// whose handlers reply by number, with blobs. The C ABI (core/CApi.cpp) has no blobs, so these sit on
// the core itself.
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

/** Every method is safe to call from any thread. */
class NativeApi {
public:
  /**
   * Runs on the core's routing thread. `reply` is a ticket for `succeed` or `fail`, which may come later
   * and from any thread; the first of them counts and later ones are ignored.
   */
  using Handler = std::function<void(const std::string& method, const std::string& params, uint64_t reply)>;

  NativeApi(Core& core, std::shared_ptr<BlobSink> blobs);

  /** Over `Core::shared()`; never destroyed. */
  static NativeApi& shared();

  /** False if the name is taken, reserved or invalid. */
  bool registerDomain(const std::string& name, Handler handler);
  /** False if there is no such domain. Once it returns, the handler is not running on another thread. */
  bool unregisterDomain(const std::string& name);
  /** Best effort, as `Core::emit`. */
  void emit(const std::string& domain, const std::string& event, const std::optional<std::string>& params);
  bool isEnabled(const std::string& domain);
  /** One listener per domain; an empty one removes it. */
  void setEnabledListener(const std::string& domain, EnabledListener listener);

  /**
   * Attaches bytes to a reply that has not gone out, and returns their index in its `channels[]`; -1 if
   * the reply is gone or full. The channels are opened when the reply succeeds.
   */
  int addBlob(uint64_t reply, std::vector<uint8_t> bytes);
  void succeed(uint64_t reply, std::string json);
  /** `<Code>: <text>` picks the error code; anything else is `Internal`. */
  void fail(uint64_t reply, const std::string& message);

private:
  struct State;
  Core& _core;
  const std::shared_ptr<BlobSink> _blobs;
  // The core's handlers hold it, so it outlives this object if they do.
  const std::shared_ptr<State> _state;
};

} // namespace nitrodebugger
