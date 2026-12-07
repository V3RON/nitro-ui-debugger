// The `SampleSwiftKotlin` domain on iOS, served through nitro-ui-debugger's Swift API.
// SampleDomain.kt is the same domain on Android.
import Foundation
import NitroDebugger

private let domain = "SampleSwiftKotlin"

final class SampleDomain: @unchecked Sendable {
  /// Registers the domain once per process; later calls do nothing.
  static func register() {
    _ = registered
  }

  private static let registered: Void = SampleDomain().serve()

  private let queue = DispatchQueue(label: "sample-swift-kotlin.debug")
  // Used on `queue` only.
  private var timer: DispatchSourceTimer?
  private var ticks = 0

  private func serve() {
    // False in Release builds, and if the name is taken.
    guard NitroDebug.registerDomain(domain, handler: handle) else { return }
    // Runs on the debugger's routing thread: hand over and return.
    NitroDebug.setEnabledListener(domain) { enabled in
      self.queue.async { self.setTicking(enabled) }
    }
  }

  // Runs on the debugger's routing thread, so it must not block.
  @Sendable private func handle(method: String, params: String, reply: NitroDebug.Reply) {
    switch method {
    case "SampleSwiftKotlin.ping":
      reply.success("{\"pong\":true,\"echo\":\(params)}")
    case "SampleSwiftKotlin.later":
      // A reply can come later, from any thread.
      queue.asyncAfter(deadline: .now() + .milliseconds(200)) {
        reply.success("{\"later\":true,\"echo\":\(params)}")
      }
    case "SampleSwiftKotlin.blob":
      let bytes = Data((0..<256 * 1024).map { UInt8($0 % 251) })
      // The bytes go out with this reply; the JSON refers to them by the index.
      let channel = reply.sendBlob(bytes)
      reply.success("{\"data\":{\"channel\":\(channel)},\"byteLength\":\(bytes.count)}")
    default:
      reply.failure("MethodNotFound: no method \(method)")
    }
  }

  private func setTicking(_ enabled: Bool) {
    timer?.cancel()
    timer = nil
    guard enabled else { return }
    let source = DispatchSource.makeTimerSource(queue: queue)
    source.schedule(deadline: .now() + 1, repeating: 1)
    source.setEventHandler {
      // The listener may still be waiting its turn on this queue.
      guard NitroDebug.isEnabled(domain) else { return }
      self.ticks += 1
      NitroDebug.emit(domain, "tick", "{\"seq\":\(self.ticks)}")
    }
    source.resume()
    timer = source
  }
}
