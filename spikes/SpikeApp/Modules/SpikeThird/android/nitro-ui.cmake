# Nothing references the JNI entry point at link time, so pull its object file in explicitly.
target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=Java_com_margelo_nitro_app_spikethird_ThirdStartup_nativeBind")
