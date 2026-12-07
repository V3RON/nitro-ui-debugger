// The Android platform layer: JNI between the Kotlin socket (android/src/main/java) and the core.
// Nothing references this object file, so android/nitro-ui.cmake forces each entry point (SPEC §8.4).
//
// Threads: Kotlin calls in from its one socket thread. Calls out to Java are made on the core's
// routing thread only, which the task wrapper attaches to the JVM. The core is also entered from
// threads Java does not know (a third party's `emit` or `reply`), so anything that would reach Java
// from one of those is posted to the routing thread first.
#include "../core/nd_config.h"

// `cpp/` is also compiled for iOS.
#if defined(__ANDROID__) && NITRO_DEBUGGER_ENABLED

#include "../core/Core.hpp"
#include "../link/DeviceLink.hpp"

#include <android/log.h>
#include <jni.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace {

using nitrodebugger::Core;

// Set once by `nativeStart`, before any thread that reads them can exist.
JavaVM* javaVm = nullptr;
jclass bridge = nullptr;
jmethodID connectMethod = nullptr;
jmethodID sendTextMethod = nullptr;
jmethodID sendBinaryMethod = nullptr;
jmethodID sendPingMethod = nullptr;
jmethodID closeMethod = nullptr;

void logLine(const std::string& message) {
  __android_log_print(ANDROID_LOG_INFO, "NitroDebugger", "%s", message.c_str());
}

/** This thread's JNIEnv, attaching it until it exits if Java does not know it yet. */
JNIEnv* attachedEnv() {
  JNIEnv* env = nullptr;
  if (javaVm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_OK) return env;
  struct Attachment {
    bool attached = false;
    ~Attachment() {
      if (attached) javaVm->DetachCurrentThread();
    }
  };
  thread_local Attachment attachment;
  JavaVMAttachArgs arguments{JNI_VERSION_1_6, "nitro-debugger-routing", nullptr};
  if (javaVm->AttachCurrentThread(&env, &arguments) != JNI_OK) return nullptr;
  attachment.attached = true;
  return env;
}

void clearException(JNIEnv* env) {
  if (!env->ExceptionCheck()) return;
  env->ExceptionDescribe();
  env->ExceptionClear();
}

std::string toString(JNIEnv* env, jbyteArray bytes) {
  std::string out(static_cast<size_t>(env->GetArrayLength(bytes)), '\0');
  env->GetByteArrayRegion(bytes, 0, static_cast<jsize>(out.size()), reinterpret_cast<jbyte*>(out.data()));
  return out;
}

/** Null when the JVM is out of memory. */
jbyteArray toByteArray(JNIEnv* env, const void* data, size_t size) {
  jbyteArray array = env->NewByteArray(static_cast<jsize>(size));
  if (array == nullptr) {
    clearException(env);
    return nullptr;
  }
  env->SetByteArrayRegion(array, 0, static_cast<jsize>(size), static_cast<const jbyte*>(data));
  return array;
}

/** Runs `call` on the routing thread, at once if this is it. */
void onRoutingThread(std::function<void(JNIEnv*)> call) {
  nitrodebugger::RoutingThread& thread = Core::shared().routingThread();
  auto run = [call = std::move(call)] {
    JNIEnv* env = attachedEnv();
    if (env == nullptr) return;
    call(env);
    clearException(env);
  };
  if (thread.isCurrent()) {
    run();
  } else {
    thread.post(std::move(run));
  }
}

/** `NativeCore.send…(socket, bytes)`. */
void send(jmethodID method, jlong socket, const void* data, size_t size, JNIEnv* env) {
  jbyteArray array = toByteArray(env, data, size);
  if (array == nullptr) return;
  env->CallStaticVoidMethod(bridge, method, socket, array);
  clearException(env);
  // A flush writes many messages in one task.
  env->DeleteLocalRef(array);
}

/** What the core, and the link in front of it, write to: the Kotlin socket numbered `socket`. */
class SocketTransport final : public nitrodebugger::Transport {
public:
  explicit SocketTransport(jlong socket) : _socket(socket) {}

  void sendText(std::string text) override {
    onRoutingThread([socket = _socket, text = std::move(text)](JNIEnv* env) {
      send(sendTextMethod, socket, text.data(), text.size(), env);
    });
  }

  void sendBinary(std::vector<uint8_t> frame) override {
    onRoutingThread([socket = _socket, frame = std::move(frame)](JNIEnv* env) {
      send(sendBinaryMethod, socket, frame.data(), frame.size(), env);
    });
  }

  void sendPing(const std::string& payload) override {
    onRoutingThread([socket = _socket, payload](JNIEnv* env) {
      send(sendPingMethod, socket, payload.data(), payload.size(), env);
    });
  }

  void close(uint16_t code, const std::string& reason) override {
    onRoutingThread([socket = _socket, code, reason](JNIEnv* env) {
      jbyteArray array = toByteArray(env, reason.data(), reason.size());
      if (array == nullptr) return;
      env->CallStaticVoidMethod(bridge, closeMethod, socket, static_cast<jint>(code), array);
      clearException(env);
      env->DeleteLocalRef(array);
    });
  }

private:
  const jlong _socket;
};

} // namespace

extern "C" {

JNIEXPORT void JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeStart(
    JNIEnv* env, jclass clazz, jbyteArray appId, jbyteArray stableId, jbyteArray name, jbyteArray model,
    jbyteArray osVersion, jbyteArray avdName, jint pid) {
  env->GetJavaVM(&javaVm);
  // Looked up here, on a Java thread: a native thread only sees the system's classes.
  bridge = static_cast<jclass>(env->NewGlobalRef(clazz));
  // Checked one by one: under CheckJNI another JNI call with an exception pending aborts the app.
  // A missing method throws into Kotlin when this returns.
  if (!(connectMethod = env->GetStaticMethodID(clazz, "connect", "([B)V"))) return;
  if (!(sendTextMethod = env->GetStaticMethodID(clazz, "sendText", "(J[B)V"))) return;
  if (!(sendBinaryMethod = env->GetStaticMethodID(clazz, "sendBinary", "(J[B)V"))) return;
  if (!(sendPingMethod = env->GetStaticMethodID(clazz, "sendPing", "(J[B)V"))) return;
  if (!(closeMethod = env->GetStaticMethodID(clazz, "close", "(JI[B)V"))) return;

  Core& core = Core::shared();
  core.setLogger(logLine);
  // The routing thread is a plain C++ thread. The frame frees what a task leaves behind.
  core.routingThread().setTaskWrapper([](const nitrodebugger::RoutingThread::Task& task) {
    JNIEnv* env = attachedEnv();
    const bool framed = env != nullptr && env->PushLocalFrame(16) == JNI_OK;
    task();
    if (framed) env->PopLocalFrame(nullptr);
  });

  nitrodebugger::Identity identity;
  identity.platform = "android";
  identity.appId = toString(env, appId);
  identity.stableId = toString(env, stableId);
  identity.name = toString(env, name);
  identity.model = toString(env, model);
  identity.osVersion = toString(env, osVersion);
  if (avdName != nullptr) identity.avdName = toString(env, avdName);
  identity.pid = pid;
  core.setIdentity(std::move(identity));
  // Before the first socket opens (cpp/link/DeviceLink.hpp).
  nitrodebugger::installDeviceLink(core);
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeListen(JNIEnv*, jclass) {
  Core::shared().setConnector([](const std::string& url) {
    onRoutingThread([url](JNIEnv* env) {
      jbyteArray array = toByteArray(env, url.data(), url.size());
      if (array == nullptr) return;
      env->CallStaticVoidMethod(bridge, connectMethod, array);
      clearException(env);
      env->DeleteLocalRef(array);
    });
  });
}

JNIEXPORT jlong JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeOpened(JNIEnv* env, jclass,
                                                                                         jlong socket, jbyteArray url) {
  return static_cast<jlong>(
      Core::shared().transportOpened(std::make_shared<SocketTransport>(socket), toString(env, url)));
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeText(JNIEnv* env, jclass,
                                                                                      jlong connection, jbyteArray text) {
  Core::shared().transportText(static_cast<uint64_t>(connection), toString(env, text));
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeBinary(JNIEnv* env, jclass,
                                                                                        jlong connection,
                                                                                        jbyteArray frame) {
  std::vector<uint8_t> bytes(static_cast<size_t>(env->GetArrayLength(frame)));
  env->GetByteArrayRegion(frame, 0, static_cast<jsize>(bytes.size()), reinterpret_cast<jbyte*>(bytes.data()));
  Core::shared().transportBinary(static_cast<uint64_t>(connection), std::move(bytes));
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativePong(JNIEnv* env, jclass,
                                                                                      jlong connection,
                                                                                      jbyteArray payload) {
  Core::shared().transportPong(static_cast<uint64_t>(connection), toString(env, payload));
}

JNIEXPORT void JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeClosed(JNIEnv*, jclass,
                                                                                        jlong connection) {
  Core::shared().transportClosed(static_cast<uint64_t>(connection));
}

} // extern "C"

#endif
