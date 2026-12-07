#include <SpikeDebug/DebugCore.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

#if defined(__ANDROID__)
#include <android/log.h>
#elif defined(__APPLE__)
#include <os/log.h>
#endif

namespace spikedebug {
namespace {

struct Domain {
  int owner = 0; // 0 = native, otherwise the JS runtime generation
  nd_handler_fn native = nullptr;
  void* user = nullptr;
  JsHandler js;
};

struct Listener {
  std::string event;
  nd_listener_fn fn;
  void* user;
};

struct State {
  std::mutex mutex;
  SendText sendText;
  SendBinary sendBinary;
  std::map<std::string, Domain> domains;
  std::vector<Listener> listeners;
  std::vector<std::string> marks;
  std::string identity = "null";
  std::string connectionId;
  int generation = 0;
  int liveRuntimes = 0;
  int destroyedRuntimes = 0;
  int connections = 0;
  int64_t nextCallId = 1000000;
  std::map<int64_t, std::pair<nd_result_fn, void*>> pendingCalls;
  int textIn = 0, textOut = 0, binaryIn = 0, binaryOut = 0;
};

// Function-local static: safe whatever order the +load methods and initializers run in.
State& state() {
  static State* instance = new State();
  return *instance;
}

int64_t nowMillis() {
  using namespace std::chrono;
  return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

std::string threadName() {
  char buffer[32];
  std::snprintf(buffer, sizeof(buffer), "%zx", std::hash<std::thread::id>{}(std::this_thread::get_id()) & 0xffff);
  return buffer;
}

// Minimal JSON scanning for the spike: the hub writes compact JSON.
size_t skipValue(const std::string& s, size_t at) {
  int depth = 0;
  bool inString = false;
  for (size_t i = at; i < s.size(); i++) {
    char c = s[i];
    if (inString) {
      if (c == '\\') i++;
      else if (c == '"') { inString = false; if (depth == 0) return i + 1; }
      continue;
    }
    if (c == '"') inString = true;
    else if (c == '{' || c == '[') depth++;
    else if (c == '}' || c == ']') { depth--; if (depth == 0) return i + 1; if (depth < 0) return i; }
    else if (depth == 0 && (c == ',')) return i;
  }
  return s.size();
}

std::string rawField(const std::string& json, const std::string& key) {
  std::string needle = "\"" + key + "\":";
  size_t at = json.find(needle);
  if (at == std::string::npos) return "";
  size_t start = at + needle.size();
  size_t end = skipValue(json, start);
  return json.substr(start, end - start);
}

std::string stringField(const std::string& json, const std::string& key) {
  std::string raw = rawField(json, key);
  if (raw.size() >= 2 && raw.front() == '"') return raw.substr(1, raw.size() - 2);
  return "";
}

void send(const std::string& text) {
  SendText sendText;
  {
    std::lock_guard lock(state().mutex);
    sendText = state().sendText;
    if (sendText) state().textOut++;
  }
  if (sendText) sendText(text);
}

void replyTo(const std::string& id, const std::string& result, const std::string& error) {
  if (error.empty()) send("{\"id\":" + id + ",\"result\":" + (result.empty() ? "null" : result) + "}");
  else send("{\"id\":" + id + ",\"error\":{\"message\":\"" + escape(error) + "\"}}");
}

struct NativeReplyContext {
  std::string id;
};

void nativeReply(void* context, const char* result, const char* error) {
  std::unique_ptr<NativeReplyContext> owned(static_cast<NativeReplyContext*>(context));
  replyTo(owned->id, result ? result : "", error ? error : "");
}

// ---- C ABI ----

int apiRegisterDomain(const char* name, nd_handler_fn handler, void* user) {
  std::lock_guard lock(state().mutex);
  if (state().domains.count(name) != 0) return -1;
  state().domains[name] = Domain{0, handler, user, {}};
  state().marks.push_back(std::string("native domain registered: ") + name + " @" + std::to_string(nowMillis()));
  return 0;
}

void apiEmit(const char* domain, const char* event, const char* params) {
  send(std::string("{\"method\":\"") + domain + "." + event + "\",\"params\":" + (params ? params : "null") + "}");
}

int apiSubscribe(const char* event, nd_listener_fn listener, void* user) {
  std::lock_guard lock(state().mutex);
  state().listeners.push_back(Listener{event, listener, user});
  return static_cast<int>(state().listeners.size());
}

void apiCall(const char* method, const char* params, nd_result_fn onResult, void* user) {
  std::string target = method;
  std::string domain = target.substr(0, target.find('.'));
  Domain local;
  bool isLocal = false;
  int64_t id;
  {
    std::lock_guard lock(state().mutex);
    auto found = state().domains.find(domain);
    if (found != state().domains.end() && found->second.native != nullptr) { local = found->second; isLocal = true; }
    id = state().nextCallId++;
    if (!isLocal) state().pendingCalls[id] = {onResult, user};
  }
  if (isLocal) {
    // Same device: dispatch directly, no network.
    struct Ctx { nd_result_fn fn; void* user; };
    auto* ctx = new Ctx{onResult, user};
    local.native(local.user, target.c_str(), params ? params : "null",
                 [](void* c, const char* r, const char* e) {
                   std::unique_ptr<Ctx> owned(static_cast<Ctx*>(c));
                   owned->fn(owned->user, r, e);
                 }, ctx);
    return;
  }
  send("{\"id\":" + std::to_string(id) + ",\"method\":\"" + target + "\",\"params\":" + (params ? params : "null") + "}");
}

const nd_api_v1 api = {1, sizeof(nd_api_v1), apiRegisterDomain, apiEmit, apiSubscribe, apiCall};

} // namespace

void log(const std::string& message) {
#if defined(__ANDROID__)
  __android_log_print(ANDROID_LOG_INFO, "SPIKE", "%s", message.c_str());
#elif defined(__APPLE__)
  os_log(OS_LOG_DEFAULT, "SPIKE %{public}s", message.c_str());
#endif
}

void mark(const std::string& what) {
  std::string entry = what + " @" + std::to_string(nowMillis()) + " thread=" + threadName();
  {
    std::lock_guard lock(state().mutex);
    state().marks.push_back(entry);
  }
  log("mark " + entry);
}

void setIdentity(const std::string& identityJSON) {
  std::lock_guard lock(state().mutex);
  state().identity = identityJSON;
}

void setTransport(SendText sendText, SendBinary sendBinary) {
  std::lock_guard lock(state().mutex);
  state().sendText = std::move(sendText);
  state().sendBinary = std::move(sendBinary);
}

void clearTransport() {
  std::lock_guard lock(state().mutex);
  state().sendText = nullptr;
  state().sendBinary = nullptr;
}

void onSocketOpen(const std::string& connectionId) {
  std::string identity;
  {
    std::lock_guard lock(state().mutex);
    state().connectionId = connectionId;
    state().connections++;
    identity = state().identity;
  }
  mark("socket open " + connectionId);
  send("{\"method\":\"Device.hello\",\"params\":{\"connectionId\":\"" + connectionId + "\",\"identity\":" + identity + "}}");
}

void onText(const std::string& text) {
  {
    std::lock_guard lock(state().mutex);
    state().textIn++;
  }
  std::string id = rawField(text, "id");
  std::string method = stringField(text, "method");
  std::string params = rawField(text, "params");
  if (params.empty()) params = "null";

  if (method.empty()) {
    // A reply to one of our calls.
    std::pair<nd_result_fn, void*> pending{nullptr, nullptr};
    {
      std::lock_guard lock(state().mutex);
      auto found = state().pendingCalls.find(std::atoll(id.c_str()));
      if (found != state().pendingCalls.end()) { pending = found->second; state().pendingCalls.erase(found); }
    }
    if (pending.first != nullptr) {
      std::string result = rawField(text, "result");
      std::string error = rawField(text, "error");
      pending.first(pending.second, result.empty() ? nullptr : result.c_str(), error.empty() ? nullptr : error.c_str());
    }
    return;
  }

  if (id.empty()) {
    // An event: hand it to subscribers.
    std::vector<Listener> matching;
    {
      std::lock_guard lock(state().mutex);
      for (const auto& listener : state().listeners) if (listener.event == method) matching.push_back(listener);
    }
    for (const auto& listener : matching) listener.fn(listener.user, method.c_str(), params.c_str());
    return;
  }

  if (method == "Device.state") return replyTo(id, stateJSON(), "");

  std::string domainName = method.substr(0, method.find('.'));
  Domain domain;
  bool found = false;
  {
    std::lock_guard lock(state().mutex);
    auto it = state().domains.find(domainName);
    if (it != state().domains.end()) { domain = it->second; found = true; }
  }
  if (!found) return replyTo(id, "", "TargetUnavailable: no domain " + domainName);
  if (domain.native != nullptr) {
    domain.native(domain.user, method.c_str(), params.c_str(), nativeReply, new NativeReplyContext{id});
    return;
  }
  log("dispatch to JS domain " + domainName + " from thread " + threadName());
  domain.js(method, params, [id](const std::string& result, const std::string& error) { replyTo(id, result, error); });
}

void onBinary(const uint8_t* bytes, size_t size) {
  {
    std::lock_guard lock(state().mutex);
    state().binaryIn++;
  }
  if (size < 5) return log("binary frame too short");
  uint8_t type = bytes[0];
  uint32_t channel = (uint32_t(bytes[1]) << 24) | (uint32_t(bytes[2]) << 16) | (uint32_t(bytes[3]) << 8) | bytes[4];
  log("binary in: type=" + std::to_string(type) + " channel=" + std::to_string(channel) + " payload=" + std::to_string(size - 5));
  // Echo DATA back on the same channel with the payload reversed, so the hub can tell it was processed natively.
  std::vector<uint8_t> echo(bytes, bytes + size);
  std::reverse(echo.begin() + 5, echo.end());
  SendBinary sendBinary;
  {
    std::lock_guard lock(state().mutex);
    sendBinary = state().sendBinary;
    if (sendBinary) state().binaryOut++;
  }
  if (sendBinary) sendBinary(echo.data(), echo.size());
}

int runtimeCreated() {
  int generation;
  {
    std::lock_guard lock(state().mutex);
    generation = ++state().generation;
    state().liveRuntimes++;
  }
  mark("runtime created gen=" + std::to_string(generation));
  send("{\"method\":\"Target.created\",\"params\":{\"target\":\"js\",\"generation\":" + std::to_string(generation) + "}}");
  return generation;
}

void runtimeDestroyed(int generation) {
  int removed = 0;
  {
    std::lock_guard lock(state().mutex);
    state().liveRuntimes--;
    state().destroyedRuntimes++;
    for (auto it = state().domains.begin(); it != state().domains.end();) {
      if (it->second.owner == generation) { it = state().domains.erase(it); removed++; }
      else ++it;
    }
  }
  mark("runtime destroyed gen=" + std::to_string(generation) + " jsDomainsRemoved=" + std::to_string(removed));
  send("{\"method\":\"Target.destroyed\",\"params\":{\"target\":\"js\",\"generation\":" + std::to_string(generation) + "}}");
}

void registerJsDomain(int generation, const std::string& name, JsHandler handler) {
  {
    std::lock_guard lock(state().mutex);
    state().domains[name] = Domain{generation, nullptr, nullptr, std::move(handler)};
  }
  mark("js domain registered: " + name + " gen=" + std::to_string(generation));
}

void sendBlob(int generation, const uint8_t* bytes, size_t size) {
  // Copy now: the JS buffer can go away with its runtime; the bytes we send must not.
  std::vector<uint8_t> frame(5 + size);
  frame[0] = 2; // DATA
  uint32_t channel = 1001;
  frame[1] = channel >> 24; frame[2] = (channel >> 16) & 0xff; frame[3] = (channel >> 8) & 0xff; frame[4] = channel & 0xff;
  std::copy(bytes, bytes + size, frame.begin() + 5);
  uint64_t sum = 0;
  for (size_t i = 0; i < size; i++) sum = (sum * 31 + bytes[i]) & 0xffffffff;
  send("{\"method\":\"Spike.blob\",\"params\":{\"generation\":" + std::to_string(generation) + ",\"size\":" + std::to_string(size) + ",\"sum\":" + std::to_string(sum) + "}}");
  SendBinary sendBinary;
  {
    std::lock_guard lock(state().mutex);
    sendBinary = state().sendBinary;
    if (sendBinary) state().binaryOut++;
  }
  if (sendBinary) sendBinary(frame.data(), frame.size());
}

namespace {
std::mutex connectorMutex;
std::function<void(const std::string&)>& connectorSlot() {
  static auto* slot = new std::function<void(const std::string&)>();
  return *slot;
}
} // namespace

void setConnector(std::function<void(const std::string&)> connector) {
  std::lock_guard lock(connectorMutex);
  connectorSlot() = std::move(connector);
}

void connect(const std::string& url) {
  std::function<void(const std::string&)> connector;
  {
    std::lock_guard lock(connectorMutex);
    connector = connectorSlot();
  }
  mark("connect requested by JS: " + url);
  if (connector) connector(url);
  else log("no connector installed");
}

std::string stateJSON() {
  std::lock_guard lock(state().mutex);
  auto& s = state();
  std::string domains, marks;
  for (const auto& [name, domain] : s.domains) domains += (domains.empty() ? "" : ",") + ("{\"name\":\"" + name + "\",\"owner\":" + std::to_string(domain.owner) + "}");
  for (const auto& entry : s.marks) marks += (marks.empty() ? "\"" : ",\"") + escape(entry) + "\"";
  return "{\"generation\":" + std::to_string(s.generation) + ",\"liveRuntimes\":" + std::to_string(s.liveRuntimes) +
         ",\"destroyedRuntimes\":" + std::to_string(s.destroyedRuntimes) + ",\"connections\":" + std::to_string(s.connections) +
         ",\"connectionId\":\"" + s.connectionId + "\",\"textIn\":" + std::to_string(s.textIn) + ",\"textOut\":" + std::to_string(s.textOut) +
         ",\"binaryIn\":" + std::to_string(s.binaryIn) + ",\"binaryOut\":" + std::to_string(s.binaryOut) +
         ",\"listeners\":" + std::to_string(s.listeners.size()) + ",\"domains\":[" + domains + "],\"marks\":[" + marks +
         "],\"identity\":" + s.identity + "}";
}

std::string escape(const std::string& value) {
  std::string out;
  for (char c : value) {
    if (c == '"' || c == '\\') { out += '\\'; out += c; }
    else if (c == '\n') out += "\\n";
    else if (static_cast<unsigned char>(c) < 0x20) out += ' ';
    else out += c;
  }
  return out;
}

} // namespace spikedebug

extern "C" __attribute__((visibility("default"), used)) const nd_api_v1* nitro_debug_api_v1(void) {
  return &spikedebug::api;
}
