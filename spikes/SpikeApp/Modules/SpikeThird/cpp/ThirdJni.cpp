#if defined(__ANDROID__)
#include <jni.h>

extern "C" void spike_third_bind(const char* from);

extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikethird_ThirdStartup_nativeBind(JNIEnv*, jclass) {
  spike_third_bind("activityInitializer");
}
#endif
