// Spike: the platform-neutral core of the device side (registry, router, runtime tracking).
#pragma once

#include <SpikeDebug/nitro_debug.h>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>

namespace spikedebug {

using SendText = std::function<void(const std::string&)>;
using SendBinary = std::function<void(const uint8_t*, size_t)>;
using Reply = std::function<void(const std::string& result, const std::string& error)>;
using JsHandler = std::function<void(const std::string& method, const std::string& params, Reply reply)>;

void log(const std::string& message);
// Records a timestamped milestone (e.g. "+load", "didFinishLaunching") in the state report.
void mark(const std::string& what);
void setIdentity(const std::string& identityJSON);

// Platform transport. The core calls these from any thread; they must be thread-safe.
void setTransport(SendText sendText, SendBinary sendBinary);
void clearTransport();
void onSocketOpen(const std::string& connectionId);
void onText(const std::string& text);
void onBinary(const uint8_t* bytes, size_t size);

// One per JS runtime: created by the session HybridObject's constructor, ended by its destructor.
int runtimeCreated();
void runtimeDestroyed(int generation);
void registerJsDomain(int generation, const std::string& name, JsHandler handler);
void sendBlob(int generation, const uint8_t* bytes, size_t size);

// Platform connector: opens the socket to this hub URL and remembers it for the next launch.
void setConnector(std::function<void(const std::string&)> connector);
void connect(const std::string& url);

std::string stateJSON();
std::string escape(const std::string& value);

} // namespace spikedebug

extern "C" const nd_api_v1* nitro_debug_api_v1(void);
