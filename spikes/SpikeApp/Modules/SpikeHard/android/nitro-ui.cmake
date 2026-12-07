# Included by the NitroUI CLI after this module's target is defined.
target_link_libraries(SpikeHard SpikeDebug)
target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=Java_com_margelo_nitro_app_spikehard_HardStartup_nativeBind")
