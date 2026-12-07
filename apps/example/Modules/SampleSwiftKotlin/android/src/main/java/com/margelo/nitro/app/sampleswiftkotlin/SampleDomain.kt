// The `SampleSwiftKotlin` domain on Android, served through nitro-ui-debugger's Kotlin API.
// SampleDomain.swift is the same domain on iOS.
package com.margelo.nitro.app.sampleswiftkotlin

import com.margelo.nitro.app.nitrodebugger.NitroDebug
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

private const val DOMAIN = "SampleSwiftKotlin"

internal object SampleDomain {
  // Its thread starts with the first task, so a Release app never has it.
  private val worker = Executors.newSingleThreadScheduledExecutor { task ->
    Thread(task, "sample-swift-kotlin-debug").apply { isDaemon = true }
  }

  // Used on `worker` only.
  private var timer: ScheduledFuture<*>? = null
  private var ticks = 0

  private val registered: Unit by lazy { serve() }

  /** Registers the domain once per process; later calls do nothing. */
  fun register() = registered

  private fun serve() {
    // False in Release builds, and if the name is taken.
    if (!NitroDebug.registerDomain(DOMAIN, ::handle)) return
    // Runs on the debugger's routing thread: hand over and return.
    NitroDebug.setEnabledListener(DOMAIN) { enabled -> worker.execute { setTicking(enabled) } }
  }

  // Runs on the debugger's routing thread, so it must not block.
  private fun handle(method: String, params: String, reply: NitroDebug.Reply) {
    when (method) {
      "SampleSwiftKotlin.ping" -> reply.success("""{"pong":true,"echo":$params}""")
      "SampleSwiftKotlin.later" -> {
        // A reply can come later, from any thread.
        worker.schedule({ reply.success("""{"later":true,"echo":$params}""") }, 200, TimeUnit.MILLISECONDS)
      }
      "SampleSwiftKotlin.blob" -> {
        val bytes = ByteArray(256 * 1024) { (it % 251).toByte() }
        // The bytes go out with this reply; the JSON refers to them by the index.
        val channel = reply.sendBlob(bytes)
        reply.success("""{"data":{"channel":$channel},"byteLength":${bytes.size}}""")
      }
      else -> reply.failure("MethodNotFound: no method $method")
    }
  }

  private fun setTicking(enabled: Boolean) {
    timer?.cancel(false)
    timer = null
    if (!enabled) return
    timer = worker.scheduleWithFixedDelay({
      // The listener may still be waiting its turn on this thread.
      if (NitroDebug.isEnabled(DOMAIN)) NitroDebug.emit(DOMAIN, "tick", """{"seq":${++ticks}}""")
    }, 1, 1, TimeUnit.SECONDS)
  }
}
