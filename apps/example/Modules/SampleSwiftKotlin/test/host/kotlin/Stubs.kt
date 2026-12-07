// The little of Android and of the debugger's other Kotlin that NitroDebug.kt needs on a plain JVM.
package com.margelo.nitro.app.nitrodebugger

internal const val LOG_TAG = "NitroDebugger"

internal fun String.utf8(): ByteArray = toByteArray(Charsets.UTF_8)
