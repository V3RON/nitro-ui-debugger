package com.margelo.nitro.app.spikethird

import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer

object ThirdStartup : NitroActivityInitializer {
  init {
    System.loadLibrary("NitroUIRuntime")
  }

  @JvmStatic external fun nativeBind()

  override fun onCreate(activity: NitroActivity) {
    nativeBind()
  }
}
