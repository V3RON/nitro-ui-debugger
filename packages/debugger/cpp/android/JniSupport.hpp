#pragma once

#include <jni.h>

#include <cstddef>
#include <string>

namespace nitrodebugger::jni {

inline JNIEnv* attachedEnv(JavaVM* vm) {
  JNIEnv* env = nullptr;
  if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_OK) return env;
  struct Attachment {
    JavaVM* vm = nullptr;
    ~Attachment() {
      if (vm != nullptr) vm->DetachCurrentThread();
    }
  };
  thread_local Attachment attachment;
  JavaVMAttachArgs arguments{JNI_VERSION_1_6, const_cast<char*>("nitro-debugger-routing"), nullptr};
#if defined(__ANDROID__)
  const jint attached = vm->AttachCurrentThread(&env, &arguments);
#else
  const jint attached = vm->AttachCurrentThread(reinterpret_cast<void**>(&env), &arguments);
#endif
  if (attached != JNI_OK) return nullptr;
  attachment.vm = vm;
  return env;
}

inline void clearException(JNIEnv* env) {
  if (!env->ExceptionCheck()) return;
  env->ExceptionDescribe();
  env->ExceptionClear();
}

inline std::string toString(JNIEnv* env, jbyteArray bytes) {
  std::string out(static_cast<size_t>(env->GetArrayLength(bytes)), '\0');
  env->GetByteArrayRegion(bytes, 0, static_cast<jsize>(out.size()), reinterpret_cast<jbyte*>(out.data()));
  return out;
}

inline jbyteArray toByteArray(JNIEnv* env, const void* data, size_t size) {
  jbyteArray array = env->NewByteArray(static_cast<jsize>(size));
  if (array == nullptr) {
    clearException(env);
    return nullptr;
  }
  env->SetByteArrayRegion(array, 0, static_cast<jsize>(size), static_cast<const jbyte*>(data));
  return array;
}

}
