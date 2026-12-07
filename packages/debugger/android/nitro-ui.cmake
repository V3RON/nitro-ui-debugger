# Included by the CLI's modules.cmake. Sources come from its glob over cpp/ (*.cpp only, so cpp/apple/
# stays out); cpp/android/ guards itself.

# Android defines neither DEBUG nor this, so say it (cpp/core/nd_config.h, SPEC §9).
target_compile_definitions(NitroDebugger PRIVATE "$<$<CONFIG:Debug>:NITRO_DEBUGGER_ENABLED=1>")

# The module is a static library inside libNitroUIRuntime.so, and the linker drops object files nothing
# references: JNI entry points, and code reached only through `dlsym` (SPEC §8.4). Debug only, since
# Release defines none of these.
foreach(symbol
    nitro_debug_api_v1
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeStart
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeListen
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeOpened
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeText
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeBinary
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativePong
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeClosed
    # The Kotlin API (NitroDebug.kt).
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeRegister
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeUnregister
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeEmit
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeIsEnabled
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeSetEnabledListener
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeAddBlob
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeSuccess
    Java_com_margelo_nitro_app_nitrodebugger_NitroDebugNative_nativeFailure)
  target_link_options(NitroUIRuntime PRIVATE "$<$<CONFIG:Debug>:LINKER:--undefined=${symbol}>")
endforeach()
