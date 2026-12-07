package com.margelo.nitro.app.thirdpartysample

import android.content.pm.ApplicationInfo
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer

object ThirdPartySampleStartup : NitroActivityInitializer {
  private var bound = false

  override fun onCreate(activity: NitroActivity) {
    if (bound) return
    bound = true
    if ((activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) == 0) return
    System.loadLibrary("NitroUIRuntime")
    nativeBind()
  }

  @JvmStatic private external fun nativeBind()
}
