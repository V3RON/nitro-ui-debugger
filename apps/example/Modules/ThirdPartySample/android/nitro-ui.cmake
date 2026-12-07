# The module is a static library linked into libNitroUIRuntime.so, which drops objects nothing
# references. Kotlin finds the JNI entry point by name at runtime, so force it in.
target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=Java_com_margelo_nitro_app_thirdpartysample_ThirdPartySampleStartup_nativeBind")
