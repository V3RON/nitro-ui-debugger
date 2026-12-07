package com.margelo.nitro.app.sampleswiftkotlin

import com.margelo.nitro.app.nitrodebugger.NitroDebug
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

private const val DOMAIN = "SampleSwiftKotlin"

internal object SampleDomain {
  private val worker = Executors.newSingleThreadScheduledExecutor { task ->
    Thread(task, "sample-swift-kotlin-debug").apply { isDaemon = true }
  }

  private var timer: ScheduledFuture<*>? = null
  private var ticks = 0

  private val registered: Unit by lazy { serve() }

  fun register() = registered

  private fun serve() {
    if (!NitroDebug.registerDomain(DOMAIN, ::handle)) return
    NitroDebug.setEnabledListener(DOMAIN) { enabled -> worker.execute { setTicking(enabled) } }
  }

  private fun handle(method: String, params: String, reply: NitroDebug.Reply) {
    when (method) {
      "SampleSwiftKotlin.ping" -> reply.success("""{"pong":true,"echo":$params}""")
      "SampleSwiftKotlin.later" -> {
        worker.schedule({ reply.success("""{"later":true,"echo":$params}""") }, 200, TimeUnit.MILLISECONDS)
      }
      "SampleSwiftKotlin.blob" -> {
        val bytes = ByteArray(256 * 1024) { (it % 251).toByte() }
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
      if (NitroDebug.isEnabled(DOMAIN)) NitroDebug.emit(DOMAIN, "tick", """{"seq":${++ticks}}""")
    }, 1, 1, TimeUnit.SECONDS)
  }
}
