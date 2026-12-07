import com.margelo.nitro.app.nitrodebugger.NitroDebug
import com.margelo.nitro.app.sampleswiftkotlin.SampleDomain
import java.lang.ref.WeakReference

object HostMain {
  @JvmStatic external fun run()

  @JvmStatic fun main(args: Array<String>) {
    SampleDomain.register()
    if ("--release" in args) {
      check(!NitroDebug.registerDomain("Other") { _, _, _ -> })
      check(!NitroDebug.unregisterDomain("SampleSwiftKotlin"))
      check(!NitroDebug.isEnabled("SampleSwiftKotlin"))
      NitroDebug.emit("SampleSwiftKotlin", "tick")
      NitroDebug.setEnabledListener("SampleSwiftKotlin") {}
      println("Kotlin Release: every call did nothing")
    } else {
      System.loadLibrary("NitroUIRuntime")
      checkRemovals()
      check(NitroDebug.registerDomain("Probe") { _, _, _ -> error("the probe threw") })
      run()
    }
  }

  private fun checkRemovals() {
    val (handler, listener) = registerGone()
    check(!NitroDebug.registerDomain("Gone") { _, _, _ -> })
    NitroDebug.setEnabledListener("Gone", null)
    check(NitroDebug.unregisterDomain("Gone"))
    check(!NitroDebug.unregisterDomain("Gone"))
    check(!NitroDebug.isEnabled("Gone"))
    repeat(100) {
      if (handler.get() == null && listener.get() == null) return
      System.gc()
      Thread.sleep(10)
    }
    error("a removed lambda is still held")
  }

  private fun registerGone(): Pair<WeakReference<Any>, WeakReference<Any>> {
    val first = Any()
    val second = Any()
    check(NitroDebug.registerDomain("Gone") { _, _, _ -> first.hashCode() })
    NitroDebug.setEnabledListener("Gone") { second.hashCode() }
    return WeakReference(first) to WeakReference(second)
  }
}
