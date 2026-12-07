// JNI between the Kotlin API (NitroDebug.kt) and cpp/api/NativeApi. As NitroDebuggerJni.cpp, nothing
// references this object file, so android/nitro-ui.cmake forces each entry point.
//
// Threads: Kotlin calls in from any thread. Handlers and listeners are called back on the core's routing
// thread, which is attached to the JVM there if it is not yet.
#include "../core/nd_config.h"

// `cpp/` is also compiled for iOS. ND_JNI_HOST_TEST builds it for a JDK (the sample's host test).
#if (defined(__ANDROID__) || defined(ND_JNI_HOST_TEST)) && NITRO_DEBUGGER_ENABLED

#include "../api/NativeApi.hpp"
#include "JniSupport.hpp"

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace {

using nitrodebugger::NativeApi;
using nitrodebugger::jni::attachedEnv;
using nitrodebugger::jni::clearException;
using nitrodebugger::jni::toByteArray;
using nitrodebugger::jni::toString;

/** A Kotlin object and the one method native code calls on it. */
struct Callback {
  JavaVM* vm;
  jobject object;
  jmethodID method;

  /** Null, with a Java exception pending, if the object has no such method. */
  static std::shared_ptr<Callback> of(JNIEnv* env, jobject object, const char* method, const char* signature) {
    // Looked up on the object's own class, here on a Java thread: a native thread sees only system classes.
    jclass type = env->GetObjectClass(object);
    jmethodID id = env->GetMethodID(type, method, signature);
    env->DeleteLocalRef(type);
    if (id == nullptr) return nullptr;
    JavaVM* vm = nullptr;
    env->GetJavaVM(&vm);
    // The core drops a callback on whichever thread removes it.
    return std::shared_ptr<Callback>(new Callback{vm, env->NewGlobalRef(object), id}, [](Callback* callback) {
      if (JNIEnv* env = attachedEnv(callback->vm)) env->DeleteGlobalRef(callback->object);
      delete callback;
    });
  }

  /** Runs `body` with a frame for its local references, and clears what Kotlin threw. */
  template <typename Body>
  void call(const Body& body) const {
    JNIEnv* env = attachedEnv(vm);
    if (env == nullptr || env->PushLocalFrame(8) != JNI_OK) return;
    body(env);
    clearException(env);
    env->PopLocalFrame(nullptr);
  }
};

} // namespace

#define ND_API(type, name) extern "C" JNIEXPORT type JNICALL Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_##name

ND_API(jboolean, nativeRegister)(JNIEnv* env, jclass, jbyteArray domain, jobject handler) {
  auto callback = Callback::of(env, handler, "onRequest", "([B[BJ)V");
  if (!callback) return JNI_FALSE;
  const bool registered = NativeApi::shared().registerDomain(
      toString(env, domain), [callback](const std::string& method, const std::string& params, uint64_t reply) {
        callback->call([&](JNIEnv* env) {
          jbyteArray methodBytes = toByteArray(env, method.data(), method.size());
          jbyteArray paramsBytes = methodBytes ? toByteArray(env, params.data(), params.size()) : nullptr;
          if (paramsBytes == nullptr) return NativeApi::shared().fail(reply, "Internal: out of memory");
          env->CallVoidMethod(callback->object, callback->method, methodBytes, paramsBytes, static_cast<jlong>(reply));
        });
      });
  return registered ? JNI_TRUE : JNI_FALSE;
}

ND_API(jboolean, nativeUnregister)(JNIEnv* env, jclass, jbyteArray domain) {
  return NativeApi::shared().unregisterDomain(toString(env, domain)) ? JNI_TRUE : JNI_FALSE;
}

ND_API(void, nativeEmit)(JNIEnv* env, jclass, jbyteArray domain, jbyteArray event, jbyteArray params) {
  std::optional<std::string> json;
  if (params != nullptr) json = toString(env, params);
  NativeApi::shared().emit(toString(env, domain), toString(env, event), json);
}

ND_API(jboolean, nativeIsEnabled)(JNIEnv* env, jclass, jbyteArray domain) {
  return NativeApi::shared().isEnabled(toString(env, domain)) ? JNI_TRUE : JNI_FALSE;
}

ND_API(void, nativeSetEnabledListener)(JNIEnv* env, jclass, jbyteArray domain, jobject listener) {
  if (listener == nullptr) return NativeApi::shared().setEnabledListener(toString(env, domain), {});
  auto callback = Callback::of(env, listener, "onEnabled", "(Z)V");
  if (!callback) return;
  NativeApi::shared().setEnabledListener(toString(env, domain), [callback](bool enabled) {
    callback->call([&](JNIEnv* env) {
      env->CallVoidMethod(callback->object, callback->method, enabled ? JNI_TRUE : JNI_FALSE);
    });
  });
}

ND_API(jint, nativeAddBlob)(JNIEnv* env, jclass, jlong reply, jbyteArray data) {
  std::vector<uint8_t> bytes(static_cast<size_t>(env->GetArrayLength(data)));
  env->GetByteArrayRegion(data, 0, static_cast<jsize>(bytes.size()), reinterpret_cast<jbyte*>(bytes.data()));
  return NativeApi::shared().addBlob(static_cast<uint64_t>(reply), std::move(bytes));
}

ND_API(void, nativeSuccess)(JNIEnv* env, jclass, jlong reply, jbyteArray json) {
  NativeApi::shared().succeed(static_cast<uint64_t>(reply), toString(env, json));
}

ND_API(void, nativeFailure)(JNIEnv* env, jclass, jlong reply, jbyteArray message) {
  NativeApi::shared().fail(static_cast<uint64_t>(reply), toString(env, message));
}

#undef ND_API

#endif
