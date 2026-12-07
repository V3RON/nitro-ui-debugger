import Foundation
import NitroDebugger

SampleDomain.register()

struct ProbeError: Error, CustomStringConvertible {
  var description: String { "the probe threw" }
}

func checkRemovals() {
  final class Held: Sendable {}
  weak var handler: Held?
  weak var listener: Held?
  do {
    let first = Held()
    let second = Held()
    handler = first
    listener = second
    precondition(NitroDebug.registerDomain("Gone") { _, _, _ in _ = first })
    NitroDebug.setEnabledListener("Gone") { _ in _ = second }
  }
  precondition(!NitroDebug.registerDomain("Gone") { _, _, _ in })
  NitroDebug.setEnabledListener("Gone", nil)
  precondition(NitroDebug.unregisterDomain("Gone"))
  precondition(!NitroDebug.unregisterDomain("Gone"))
  precondition(!NitroDebug.isEnabled("Gone"))
  for _ in 0..<100 where handler != nil || listener != nil { Thread.sleep(forTimeInterval: 0.01) }
  precondition(handler == nil && listener == nil, "a removed closure is still held")
}

if CommandLine.arguments.contains("--release") {
  precondition(!NitroDebug.registerDomain("Other") { _, _, _ in })
  precondition(!NitroDebug.unregisterDomain("SampleSwiftKotlin"))
  precondition(!NitroDebug.isEnabled("SampleSwiftKotlin"))
  NitroDebug.emit("SampleSwiftKotlin", "tick")
  NitroDebug.setEnabledListener("SampleSwiftKotlin") { _ in }
  print("Swift Release: every call did nothing")
} else {
  checkRemovals()
  precondition(NitroDebug.registerDomain("Probe") { _, _, _ in throw ProbeError() })
  host_device_run()
}
