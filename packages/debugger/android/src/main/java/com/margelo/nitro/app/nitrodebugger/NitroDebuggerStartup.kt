package com.margelo.nitro.app.nitrodebugger

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.ApplicationInfo
import android.os.Build
import android.provider.Settings
import android.util.Log
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer
import java.util.UUID

internal const val LOG_TAG = "NitroDebugger"

/**
 * How the debugger starts on Android (SPEC §6.1): the first Activity of a debuggable app sets the
 * identity, installs the link and connects to the hub URL saved by an earlier run, before JS.
 */
object NitroDebuggerStartup : NitroActivityInitializer {
  /** Main thread only. */
  private var started = false

  override fun onCreate(activity: NitroActivity) {
    // Kotlin is not compiled out like the native code, so a Release app stops here (SPEC §9).
    if (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) return
    // Called for each Activity; the debugger belongs to the process.
    if (started) return
    started = true
    try {
      start(activity.applicationContext)
    } catch (error: LinkageError) {
      // A debuggable app whose native code was built without the debugger. Do not take the app down.
      Log.w(LOG_TAG, "not started: $error")
    }
  }

  private fun start(context: Context) {
    System.loadLibrary("NitroUIRuntime")
    // Debug only, like everything past the check above (SPEC §9).
    val preferences = context.getSharedPreferences("nitro-ui-debugger", Context.MODE_PRIVATE)
    NativeCore.nativeStart(
      context.packageName.utf8(),
      stableId(context, preferences).utf8(),
      deviceName(context).utf8(),
      Build.MODEL.utf8(),
      Build.VERSION.RELEASE.utf8(),
      // Set by the emulator only; `ro.kernel.qemu.avd_name` is empty on API 36 [S-8].
      systemProperty("ro.boot.qemu.avd_name")?.utf8(),
      android.os.Process.myPid(),
    )
    // Before JS on a cold start (SPEC §6.1). Queued first, so that a URL JS already asked for wins.
    HubSocket.start(preferences)
    NativeCore.nativeListen()
  }

  // SPEC-GAP: §4.2 does not say what to report if `ANDROID_ID` is missing. The hub refuses an empty
  // `stableId`, so an id of our own stands in, saved so the device key stays the same.
  @SuppressLint("HardwareIds")
  private fun stableId(context: Context, preferences: SharedPreferences): String {
    val androidId = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
    if (!androidId.isNullOrEmpty()) return androidId
    preferences.getString("stableId", null)?.let { return it }
    val created = UUID.randomUUID().toString()
    preferences.edit().putString("stableId", created).apply()
    return created
  }

  // SPEC-GAP: §4.2 names no source for `name` on Android. The user's name for the device, else the model.
  private fun deviceName(context: Context): String =
    Settings.Global.getString(context.contentResolver, "device_name")?.takeIf { it.isNotEmpty() } ?: Build.MODEL

  @SuppressLint("PrivateApi")
  private fun systemProperty(name: String): String? = runCatching {
    val properties = Class.forName("android.os.SystemProperties")
    properties.getMethod("get", String::class.java).invoke(null, name) as String
  }.getOrNull()?.takeIf { it.isNotEmpty() }
}

/** Strings cross JNI as UTF-8 bytes: JNI's own conversion is "modified UTF-8", which has no emoji. */
internal fun String.utf8(): ByteArray = toByteArray(Charsets.UTF_8)
