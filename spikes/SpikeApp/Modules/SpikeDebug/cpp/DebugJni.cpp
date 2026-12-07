// Android glue between the Kotlin socket (DebugStartup) and the C++ core.
#if defined(__ANDROID__)
#include <SpikeDebug/DebugCore.hpp>

#include <jni.h>
#include <string>
#include <vector>

namespace {
JavaVM* vm = nullptr;
jclass startupClass = nullptr;
jmethodID connectMethod = nullptr;
jmethodID sendTextMethod = nullptr;
jmethodID sendBinaryMethod = nullptr;

// Attaches native threads (e.g. Nitro's thread pool) and detaches them when they exit.
struct Attachment {
  bool attached = false;
  ~Attachment() {
    if (attached) vm->DetachCurrentThread();
  }
};

JNIEnv* env() {
  JNIEnv* result = nullptr;
  if (vm->GetEnv(reinterpret_cast<void**>(&result), JNI_VERSION_1_6) == JNI_OK) return result;
  thread_local Attachment attachment;
  vm->AttachCurrentThread(&result, nullptr);
  attachment.attached = true;
  return result;
}

std::string string(JNIEnv* e, jstring value) {
  const char* chars = e->GetStringUTFChars(value, nullptr);
  std::string result(chars);
  e->ReleaseStringUTFChars(value, chars);
  return result;
}
} // namespace

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeInstall(JNIEnv* e, jclass clazz) {
  e->GetJavaVM(&vm);
  startupClass = static_cast<jclass>(e->NewGlobalRef(clazz));
  connectMethod = e->GetStaticMethodID(startupClass, "connectFromNative", "(Ljava/lang/String;)V");
  sendTextMethod = e->GetStaticMethodID(startupClass, "sendText", "(Ljava/lang/String;)V");
  sendBinaryMethod = e->GetStaticMethodID(startupClass, "sendBinary", "([B)V");
  spikedebug::setConnector([](const std::string& url) {
    JNIEnv* e = env();
    jstring value = e->NewStringUTF(url.c_str());
    e->CallStaticVoidMethod(startupClass, connectMethod, value);
    e->DeleteLocalRef(value);
  });
}

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeMark(JNIEnv* e, jclass, jstring what) {
  spikedebug::mark(string(e, what));
}

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeSetIdentity(JNIEnv* e, jclass, jstring json) {
  spikedebug::setIdentity(string(e, json));
}

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeOnOpen(JNIEnv* e, jclass, jstring connectionId) {
  spikedebug::setTransport(
      [](const std::string& text) {
        JNIEnv* e = env();
        jstring value = e->NewStringUTF(text.c_str());
        e->CallStaticVoidMethod(startupClass, sendTextMethod, value);
        e->DeleteLocalRef(value);
      },
      [](const uint8_t* bytes, size_t size) {
        JNIEnv* e = env();
        jbyteArray array = e->NewByteArray(static_cast<jsize>(size));
        e->SetByteArrayRegion(array, 0, static_cast<jsize>(size), reinterpret_cast<const jbyte*>(bytes));
        e->CallStaticVoidMethod(startupClass, sendBinaryMethod, array);
        e->DeleteLocalRef(array);
      });
  spikedebug::onSocketOpen(string(e, connectionId));
}

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeOnText(JNIEnv* e, jclass, jstring text) {
  spikedebug::onText(string(e, text));
}

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeOnBinary(JNIEnv* e, jclass, jbyteArray bytes) {
  jsize size = e->GetArrayLength(bytes);
  std::vector<uint8_t> buffer(size);
  e->GetByteArrayRegion(bytes, 0, size, reinterpret_cast<jbyte*>(buffer.data()));
  spikedebug::onBinary(buffer.data(), buffer.size());
}

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeOnClosed(JNIEnv*, jclass) {
  spikedebug::clearTransport();
}
#endif
