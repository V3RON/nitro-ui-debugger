package com.margelo.nitro.app.thirdpartysample

import android.content.pm.ApplicationInfo
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer

/** Offers the module to the debugger, if the app has it. Declared in package.json. */
object ThirdPartySampleStartup : NitroActivityInitializer {
  // Main thread only.
  private var bound = false

  // Runs for every Activity; the binding is per process.
  override fun onCreate(activity: NitroActivity) {
    if (bound) return
    bound = true
    // The debugger exists only in debuggable builds; skip the lookup otherwise.
    if ((activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) == 0) return
    System.loadLibrary("NitroUIRuntime")
    nativeBind()
  }

  @JvmStatic private external fun nativeBind()
}
