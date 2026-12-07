#include "../core/nd_config.h"

#if defined(__ANDROID__) && NITRO_DEBUGGER_ENABLED

#include "../core/Core.hpp"
#include "../link/DeviceLink.hpp"
#include "JniSupport.hpp"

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
using nitrodebugger::jni::clearException;
using nitrodebugger::jni::toByteArray;
using nitrodebugger::jni::toString;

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

JNIEnv* attachedEnv() {
  return nitrodebugger::jni::attachedEnv(javaVm);
}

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

void send(jmethodID method, jlong socket, const void* data, size_t size, JNIEnv* env) {
  jbyteArray array = toByteArray(env, data, size);
  if (array == nullptr) return;
  env->CallStaticVoidMethod(bridge, method, socket, array);
  clearException(env);
  env->DeleteLocalRef(array);
}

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

}

extern "C" {

JNIEXPORT void JNICALL Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeStart(
    JNIEnv* env, jclass clazz, jbyteArray appId, jbyteArray stableId, jbyteArray name, jbyteArray model,
    jbyteArray osVersion, jbyteArray avdName, jint pid) {
  env->GetJavaVM(&javaVm);
  bridge = static_cast<jclass>(env->NewGlobalRef(clazz));
  if (!(connectMethod = env->GetStaticMethodID(clazz, "connect", "([B)V"))) return;
  if (!(sendTextMethod = env->GetStaticMethodID(clazz, "sendText", "(J[B)V"))) return;
  if (!(sendBinaryMethod = env->GetStaticMethodID(clazz, "sendBinary", "(J[B)V"))) return;
  if (!(sendPingMethod = env->GetStaticMethodID(clazz, "sendPing", "(J[B)V"))) return;
  if (!(closeMethod = env->GetStaticMethodID(clazz, "close", "(JI[B)V"))) return;

  Core& core = Core::shared();
  core.setLogger(logLine);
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

}

#endif
