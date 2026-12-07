public import Foundation
internal import NitroDebuggerNative

/// The debugger for libraries with Swift code: serve a domain to tools.
///
/// The app needs `nitro-ui-debugger` installed. In Release builds every call does nothing:
/// `registerDomain` returns false and `isEnabled` is false.
///
/// Every function is safe to call from any thread. Handlers and enabled listeners run on the debugger's
/// routing thread, one at a time, and every other request on the device waits for them: do not block,
/// and move slow work and UI work to a queue of your own or to the main thread.
public enum NitroDebug {
  /// Serves every `<domain>.*` request. `method` is the full name, `params` is JSON text (`null` when
  /// the tool sent none). Answer `reply` once, now or later, from any thread. A thrown error is a
  /// failed reply with the error's description.
  ///
  /// Runs on the debugger's routing thread.
  public typealias Handler = @Sendable (_ method: String, _ params: String, _ reply: Reply) throws -> Void

  /// One request's answer. The first `success` or `failure` counts; answer every request: the tool gets `Timeout`, but an unanswered request stays in memory.
  public struct Reply: Sendable {
    fileprivate let ticket: UInt64

    /// Answers with a result, as JSON text.
    public func success(_ json: String = "null") {
      ndn_reply_success(ticket, json)
    }

    /// Answers with an error. Start the message with `InvalidParams: `, `MethodNotFound: `,
    /// `TargetUnavailable: ` or `Timeout: ` to pick the code; otherwise it is `Internal`.
    public func failure(_ message: String) {
      ndn_reply_failure(ticket, message)
    }

    /// Attaches a copy of `data` to this reply and returns its index: put `{ "channel": <index> }` in
    /// the JSON you pass to `success`. Call it before `success`. -1 after the reply, beyond 64 blobs,
    /// and in Release.
    public func sendBlob(_ data: Data) -> Int {
      Int(data.withUnsafeBytes { ndn_reply_add_blob(ticket, $0.baseAddress, $0.count) })
    }
  }

  /// Starts serving a domain: `[A-Z][A-Za-z0-9]*`, with your vendor prefix. Register once per process.
  /// False if the name is taken, reserved or invalid, and always in Release.
  @discardableResult
  public static func registerDomain(_ name: String, handler: @escaping Handler) -> Bool {
    ndn_register_domain(
      name,
      { user, method, params, ticket in
        let box = Unmanaged<Box<Handler>>.fromOpaque(user!).takeUnretainedValue()
        let reply = Reply(ticket: ticket)
        do {
          try box.value(String(cString: method!), String(cString: params!), reply)
        } catch {
          reply.failure(String(describing: error))
        }
      },
      Box(handler).retained(),
      { Unmanaged<Box<Handler>>.fromOpaque($0!).release() }
    )
  }

  /// Stops serving a domain. Once it returns, the handler is not running on another thread and will not
  /// run again. False if there was no such domain.
  @discardableResult
  public static func unregisterDomain(_ name: String) -> Bool {
    ndn_unregister_domain(name)
  }

  /// Sends the event `<domain>.<event>` to the tools that enabled the domain, with `json` as its params.
  /// Best effort: dropped while disconnected, when nobody listens, or if `json` is not JSON.
  public static func emit(_ domain: String, _ event: String, _ json: String? = nil) {
    ndn_emit(domain, event, json)
  }

  /// Whether any tool wants the domain's events.
  public static func isEnabled(_ domain: String) -> Bool {
    ndn_is_enabled(domain)
  }

  /// Sets the domain's one listener, told when the first tool enables it and when the last one disables
  /// it. If it is enabled already, the listener hears `true` soon after. `nil` removes it.
  ///
  /// Runs on the debugger's routing thread.
  public static func setEnabledListener(_ domain: String, _ listener: (@Sendable (_ enabled: Bool) -> Void)?) {
    guard let listener else {
      ndn_set_enabled_listener(domain, nil, nil, nil)
      return
    }
    typealias Listener = @Sendable (Bool) -> Void
    ndn_set_enabled_listener(
      domain,
      { user, enabled in
        Unmanaged<Box<Listener>>.fromOpaque(user!).takeUnretainedValue().value(enabled)
      },
      Box<Listener>(listener).retained(),
      { Unmanaged<Box<Listener>>.fromOpaque($0!).release() }
    )
  }
}

/// A Swift closure as the `void*` of a C callback.
private final class Box<Value> {
  let value: Value
  init(_ value: Value) { self.value = value }
  func retained() -> UnsafeMutableRawPointer { Unmanaged.passRetained(self).toOpaque() }
}
