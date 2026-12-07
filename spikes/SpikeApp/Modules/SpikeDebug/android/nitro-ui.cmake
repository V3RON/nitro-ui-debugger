# Included by the NitroUI CLI after this module's static library is defined.
# Nothing in the app references the JNI glue, so a plain static link would drop it. Pull its object file in.
target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=Java_com_margelo_nitro_app_spikedebug_DebugStartup_nativeInstall")
