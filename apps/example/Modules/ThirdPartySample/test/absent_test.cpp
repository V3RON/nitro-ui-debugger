// The binding in a process without the debugger (the core is not linked in), and against tables the
// test makes up, to see what it does with a debugger that is too old or refuses it.
#include "SampleBinding.hpp"

#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#define CHECK(condition)                                                                 \
  do {                                                                                   \
    if (!(condition)) {                                                                  \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #condition); \
      std::abort();                                                                      \
    }                                                                                    \
  } while (0)

namespace {

std::mutex mutex;
nd_handler_fn handler = nullptr;
void* handlerUser = nullptr;
int calls = 0; // of any function of a fake table
int listeners = 0;
int registerResult = 0;
std::vector<std::string> replies;

int registerDomain(const char* domain, nd_handler_fn function, void* user) {
  calls++;
  CHECK(std::strcmp(domain, "Sample") == 0);
  handler = function;
  handlerUser = user;
  return registerResult;
}
void emit(const char*, const char*, const char*) { calls++; }
int subscribe(const char*, nd_listener_fn, void*) { return -1; }
void call(const char* method, const char*, nd_result_fn onResult, void* user) {
  calls++;
  CHECK(std::strcmp(method, "Hub.time") == 0);
  onResult(user, nullptr, "Timeout: Hub.time got no reply within 10 s");
}
int unregisterDomain(const char*) { return 0; }
int unsubscribe(int) { return 0; }
int isEnabled(const char*) { return 0; }
void setEnabledListener(const char*, void (*)(void*, int), void*) {
  calls++;
  listeners++;
}

nd_api_v1 table() {
  return {1,    sizeof(nd_api_v1), registerDomain,   emit,        subscribe,
          call, unregisterDomain,  unsubscribe,      isEnabled,   setEnabledListener};
}

void reply(void* context, const char* result, const char* error) {
  std::lock_guard lock(mutex);
  replies.push_back(std::to_string(reinterpret_cast<uintptr_t>(context)) + " " + (result ? result : "") +
                    (error ? error : ""));
}

/** Sends a request in buffers that are gone as soon as the handler returns, as the ABI allows. */
void send(uintptr_t context, const char* method, const char* params) {
  char* const methodCopy = strdup(method);
  char* const paramsCopy = strdup(params);
  handler(handlerUser, methodCopy, paramsCopy, reply, reinterpret_cast<void*>(context));
  std::free(methodCopy);
  std::free(paramsCopy);
}

size_t replyCount() {
  std::lock_guard lock(mutex);
  return replies.size();
}

} // namespace

int main() {
  CHECK(dlsym(RTLD_DEFAULT, "nitro_debug_api_v1") == nullptr);
  CHECK(thirdpartysample::findDebuggerApi() == nullptr);
  third_party_sample_bind();
  third_party_sample_bind();
  CHECK(!thirdpartysample::bindSample(nullptr));

  static nd_api_v1 api = table();
  api.version = 0;
  CHECK(!thirdpartysample::bindSample(&api));
  api = table();
  api.size = offsetof(nd_api_v1, set_enabled_listener); // one field short
  CHECK(!thirdpartysample::bindSample(&api));
  api.size = offsetof(nd_api_v1, unregister_domain); // a table that ends before it
  CHECK(!thirdpartysample::bindSample(&api));
  CHECK(calls == 0);

  api = table();
  registerResult = -1; // the name is taken
  CHECK(!thirdpartysample::bindSample(&api));
  CHECK(listeners == 0);

  // A newer table has more fields, which this module leaves alone.
  api = table();
  api.version = 2;
  api.size = sizeof(nd_api_v1) + 64;
  registerResult = 0;
  CHECK(thirdpartysample::bindSample(&api));
  CHECK(listeners == 1);

  send(1, "Sample.ping", R"({"x":1})");
  CHECK(replyCount() == 1);
  send(2, "Sample.hubTime", "null");
  send(3, "Sample.nothing", "null");
  send(4, "Sample.later", R"({"y":2})");
  CHECK(replyCount() == 3);
  std::this_thread::sleep_for(std::chrono::milliseconds(700));

  std::lock_guard lock(mutex);
  const std::vector<std::string> expected = {
      R"(1 {"pong":true,"echo":{"x":1}})",
      "2 Timeout: Hub.time got no reply within 10 s",
      "3 MethodNotFound: no method Sample.nothing",
      R"(4 {"later":true,"echo":{"y":2}})",
  };
  CHECK(replies == expected);
  std::fprintf(stderr, "absent: all checks passed\n");
  return 0;
}
