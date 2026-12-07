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

object NitroDebuggerStartup : NitroActivityInitializer {
  private var started = false

  override fun onCreate(activity: NitroActivity) {
    if (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) return
    if (started) return
    started = true
    try {
      start(activity.applicationContext)
    } catch (error: LinkageError) {
      Log.w(LOG_TAG, "not started: $error")
    }
  }

  private fun start(context: Context) {
    System.loadLibrary("NitroUIRuntime")
    val preferences = context.getSharedPreferences("nitro-ui-debugger", Context.MODE_PRIVATE)
    NativeCore.nativeStart(
      context.packageName.utf8(),
      stableId(context, preferences).utf8(),
      deviceName(context).utf8(),
      Build.MODEL.utf8(),
      Build.VERSION.RELEASE.utf8(),
      systemProperty("ro.boot.qemu.avd_name")?.utf8(),
      android.os.Process.myPid(),
    )
    HubSocket.start(preferences)
    NativeCore.nativeListen()
  }

  @SuppressLint("HardwareIds")
  private fun stableId(context: Context, preferences: SharedPreferences): String {
    val androidId = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
    if (!androidId.isNullOrEmpty()) return androidId
    preferences.getString("stableId", null)?.let { return it }
    val created = UUID.randomUUID().toString()
    preferences.edit().putString("stableId", created).apply()
    return created
  }

  private fun deviceName(context: Context): String =
    Settings.Global.getString(context.contentResolver, "device_name")?.takeIf { it.isNotEmpty() } ?: Build.MODEL

  @SuppressLint("PrivateApi")
  private fun systemProperty(name: String): String? = runCatching {
    val properties = Class.forName("android.os.SystemProperties")
    properties.getMethod("get", String::class.java).invoke(null, name) as String
  }.getOrNull()?.takeIf { it.isNotEmpty() }
}

internal fun String.utf8(): ByteArray = toByteArray(Charsets.UTF_8)
