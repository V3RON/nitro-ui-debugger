package com.margelo.nitro.app.nitrodebugger

import android.util.Log
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitroui.runtime.BuildConfig

/**
 * The debugger for libraries with Kotlin code: serve a domain to tools.
 *
 * The app needs `nitro-ui-debugger` installed. In Release builds every call does nothing:
 * [registerDomain] returns false and [isEnabled] is false.
 *
 * Every function is safe to call from any thread. Handlers and enabled listeners run on the debugger's
 * routing thread, one at a time, and every other request on the device waits for them: do not block,
 * and move slow work and UI work to a thread of your own or to the main thread. That thread has no
 * `Looper`.
 */
object NitroDebug {
  /** Serves every `<domain>.*` request. */
  fun interface Handler {
    /**
     * `method` is the full name, `params` is JSON text (`null` when the tool sent none). Answer
     * [reply] once, now or later, from any thread. An exception thrown here is a failed reply with the
     * exception's message.
     *
     * Runs on the debugger's routing thread.
     */
    fun handle(method: String, params: String, reply: Reply)
  }

  /** One request's answer. The first [success] or [failure] counts; answer every request: the tool gets `Timeout`, but an unanswered request stays in memory. */
  class Reply internal constructor(private val ticket: Long) {
    /** Answers with a result, as JSON text. */
    fun success(json: String = "null") = NitroDebugNative.nativeSuccess(ticket, json.utf8())

    /**
     * Answers with an error. Start the message with `InvalidParams: `, `MethodNotFound: `,
     * `TargetUnavailable: ` or `Timeout: ` to pick the code; otherwise it is `Internal`.
     */
    fun failure(message: String) = NitroDebugNative.nativeFailure(ticket, message.utf8())

    /**
     * Attaches a copy of [data] to this reply and returns its index: put `{ "channel": <index> }` in
     * the JSON you pass to [success]. Call it before [success]. -1 after the reply and beyond 64 blobs.
     */
    fun sendBlob(data: ByteArray): Int = NitroDebugNative.nativeAddBlob(ticket, data)
  }

  /**
   * Starts serving a domain: `[A-Z][A-Za-z0-9]*`, with your vendor prefix. Register once per process.
   * False if the name is taken, reserved or invalid, and always in Release.
   */
  fun registerDomain(name: String, handler: Handler): Boolean =
    available && NitroDebugNative.nativeRegister(name.utf8(), RequestCallback(handler))

  /**
   * Stops serving a domain. Once it returns, the handler is not running on another thread and will not
   * run again. False if there was no such domain.
   */
  fun unregisterDomain(name: String): Boolean = available && NitroDebugNative.nativeUnregister(name.utf8())

  /**
   * Sends the event `<domain>.<event>` to the tools that enabled the domain, with [json] as its params.
   * Best effort: dropped while disconnected, when nobody listens, or if [json] is not JSON.
   */
  fun emit(domain: String, event: String, json: String? = null) {
    if (available) NitroDebugNative.nativeEmit(domain.utf8(), event.utf8(), json?.utf8())
  }

  /** Whether any tool wants the domain's events. */
  fun isEnabled(domain: String): Boolean = available && NitroDebugNative.nativeIsEnabled(domain.utf8())

  /**
   * Sets the domain's one listener, told when the first tool enables it and when the last one disables
   * it. If it is enabled already, the listener hears `true` soon after. `null` removes it.
   *
   * Runs on the debugger's routing thread.
   */
  fun setEnabledListener(domain: String, listener: ((enabled: Boolean) -> Unit)?) {
    if (available) NitroDebugNative.nativeSetEnabledListener(domain.utf8(), listener?.let(::EnabledCallback))
  }

  // Kotlin is not compiled out like the native code, so Release stops here: the constant is false, and
  // no native method, which Release does not have, is ever reached.
  private val available: Boolean by lazy {
    BuildConfig.DEBUG && try {
      System.loadLibrary("NitroUIRuntime")
      // A build type whose Kotlin says Debug but whose native code was built as Release has no such
      // method: find out here, once, instead of throwing into the library later.
      NitroDebugNative.nativeIsEnabled(ByteArray(0))
      true
    } catch (error: LinkageError) {
      Log.w(LOG_TAG, "NitroDebug does nothing: $error")
      false
    }
  }
}

/** What native code calls for a request. */
@DoNotStrip
internal class RequestCallback(private val handler: NitroDebug.Handler) {
  @DoNotStrip
  fun onRequest(method: ByteArray, params: ByteArray, ticket: Long) {
    val reply = NitroDebug.Reply(ticket)
    try {
      handler.handle(String(method, Charsets.UTF_8), String(params, Charsets.UTF_8), reply)
    } catch (error: Throwable) {
      // A debugging handler must not take the app down: the tool gets the error instead.
      Log.w(LOG_TAG, "a debugger handler threw", error)
      reply.failure(error.message ?: error.javaClass.name)
    }
  }
}

/** What native code calls when a domain is enabled or disabled. */
@DoNotStrip
internal class EnabledCallback(private val listener: (Boolean) -> Unit) {
  @DoNotStrip
  fun onEnabled(enabled: Boolean) {
    try {
      listener(enabled)
    } catch (error: Throwable) {
      Log.w(LOG_TAG, "a debugger enabled listener threw", error)
    }
  }
}

/**
 * cpp/android/NitroDebuggerApiJni.cpp. A new `external fun` also needs a `--undefined` line in
 * android/nitro-ui.cmake.
 */
@DoNotStrip
internal object NitroDebugNative {
  @JvmStatic external fun nativeRegister(domain: ByteArray, handler: RequestCallback): Boolean
  @JvmStatic external fun nativeUnregister(domain: ByteArray): Boolean
  @JvmStatic external fun nativeEmit(domain: ByteArray, event: ByteArray, params: ByteArray?)
  @JvmStatic external fun nativeIsEnabled(domain: ByteArray): Boolean
  @JvmStatic external fun nativeSetEnabledListener(domain: ByteArray, listener: EnabledCallback?)
  @JvmStatic external fun nativeAddBlob(ticket: Long, data: ByteArray): Int
  @JvmStatic external fun nativeSuccess(ticket: Long, json: ByteArray)
  @JvmStatic external fun nativeFailure(ticket: Long, message: ByteArray)
}
