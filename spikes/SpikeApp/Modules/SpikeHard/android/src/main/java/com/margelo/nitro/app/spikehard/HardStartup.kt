package com.margelo.nitro.app.spikehard

import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer

object HardStartup : NitroActivityInitializer {
  init {
    System.loadLibrary("NitroUIRuntime")
  }

  @JvmStatic external fun nativeBind()

  override fun onCreate(activity: NitroActivity) {
    nativeBind()
  }
}
