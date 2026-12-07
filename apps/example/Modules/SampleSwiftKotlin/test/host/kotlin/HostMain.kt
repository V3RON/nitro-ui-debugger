// The Kotlin half of test/run.sh: the sample's own domain, on the host device.
import com.margelo.nitro.app.nitrodebugger.NitroDebug
import com.margelo.nitro.app.sampleswiftkotlin.SampleDomain

object HostMain {
  @JvmStatic external fun run()

  @JvmStatic fun main(args: Array<String>) {
    SampleDomain.register()
    if ("--release" in args) {
      // A Release build: no native library is loaded, so a native call would throw.
      check(!NitroDebug.registerDomain("Other") { _, _, _ -> })
      check(!NitroDebug.unregisterDomain("SampleSwiftKotlin"))
      check(!NitroDebug.isEnabled("SampleSwiftKotlin"))
      NitroDebug.emit("SampleSwiftKotlin", "tick")
      NitroDebug.setEnabledListener("SampleSwiftKotlin") {}
      println("Kotlin Release: every call did nothing")
    } else {
      System.loadLibrary("NitroUIRuntime")
      run()
    }
  }
}
