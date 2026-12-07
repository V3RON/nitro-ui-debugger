#if defined(__ANDROID__)

#include "SampleBinding.hpp"

#include <jni.h>

// Kept by android/nitro-ui.cmake, which names this symbol.
extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_app_thirdpartysample_ThirdPartySampleStartup_nativeBind(JNIEnv*, jclass) {
  third_party_sample_bind();
}

#endif
