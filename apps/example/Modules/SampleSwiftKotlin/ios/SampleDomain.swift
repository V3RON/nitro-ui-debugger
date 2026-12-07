import Foundation
import NitroDebugger

private let domain = "SampleSwiftKotlin"

final class SampleDomain: @unchecked Sendable {
  static func register() {
    _ = registered
  }

  private static let registered: Void = SampleDomain().serve()

  private let queue = DispatchQueue(label: "sample-swift-kotlin.debug")
  private var timer: DispatchSourceTimer?
  private var ticks = 0

  private func serve() {
    guard NitroDebug.registerDomain(domain, handler: handle) else { return }
    NitroDebug.setEnabledListener(domain) { enabled in
      self.queue.async { self.setTicking(enabled) }
    }
  }

  @Sendable private func handle(method: String, params: String, reply: NitroDebug.Reply) {
    switch method {
    case "SampleSwiftKotlin.ping":
      reply.success("{\"pong\":true,\"echo\":\(params)}")
    case "SampleSwiftKotlin.later":
      queue.asyncAfter(deadline: .now() + .milliseconds(200)) {
        reply.success("{\"later\":true,\"echo\":\(params)}")
      }
    case "SampleSwiftKotlin.blob":
      let bytes = Data((0..<256 * 1024).map { UInt8($0 % 251) })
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
      guard NitroDebug.isEnabled(domain) else { return }
      self.ticks += 1
      NitroDebug.emit(domain, "tick", "{\"seq\":\(self.ticks)}")
    }
    source.resume()
    timer = source
  }
}
