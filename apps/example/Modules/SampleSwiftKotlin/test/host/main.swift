// The Swift half of test/run.sh: the sample's own domain, on the host device.
import NitroDebugger

SampleDomain.register()

if CommandLine.arguments.contains("--release") {
  // A Release build: nothing registers and nothing is enabled.
  precondition(!NitroDebug.registerDomain("Other") { _, _, _ in })
  precondition(!NitroDebug.unregisterDomain("SampleSwiftKotlin"))
  precondition(!NitroDebug.isEnabled("SampleSwiftKotlin"))
  NitroDebug.emit("SampleSwiftKotlin", "tick")
  NitroDebug.setEnabledListener("SampleSwiftKotlin") { _ in }
  print("Swift Release: every call did nothing")
} else {
  host_device_run()
}
