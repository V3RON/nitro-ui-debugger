package com.margelo.nitro.app.nitrodebugger

import com.facebook.proguard.annotations.DoNotStrip

/**
 * Both directions of JNI (cpp/android/NitroDebuggerJni.cpp). A new `external fun` also needs a
 * `--undefined` line in android/nitro-ui.cmake.
 */
@DoNotStrip
internal object NativeCore {
  /** Identity, the link and the log. Before any socket. */
  @JvmStatic external fun nativeStart(
    appId: ByteArray,
    stableId: ByteArray,
    name: ByteArray,
    model: ByteArray,
    osVersion: ByteArray,
    avdName: ByteArray?,
    pid: Int,
  )

  /** Makes `DebugSession.connect` reach [connect]. */
  @JvmStatic external fun nativeListen()

  /** The socket is open. Returns the core's id for it, or 0 if the core closed it again. */
  @JvmStatic external fun nativeOpened(socket: Long, url: ByteArray): Long

  @JvmStatic external fun nativeText(connection: Long, text: ByteArray)

  @JvmStatic external fun nativeBinary(connection: Long, frame: ByteArray)

  @JvmStatic external fun nativePong(connection: Long, payload: ByteArray)

  @JvmStatic external fun nativeClosed(connection: Long)

  // Called from C++, on the core's routing thread. None of them blocks or calls back into the core
  // before it returns (the lock-order rule of cpp/core/Transport.hpp).

  @DoNotStrip @JvmStatic fun connect(url: ByteArray) = HubSocket.connect(String(url, Charsets.UTF_8))

  @DoNotStrip @JvmStatic fun sendText(socket: Long, text: ByteArray) = HubSocket.send(socket, WebSocketConnection.TEXT, text)

  @DoNotStrip @JvmStatic fun sendBinary(socket: Long, frame: ByteArray) = HubSocket.send(socket, WebSocketConnection.BINARY, frame)

  @DoNotStrip @JvmStatic fun sendPing(socket: Long, payload: ByteArray) = HubSocket.send(socket, WebSocketConnection.PING, payload)

  @DoNotStrip @JvmStatic fun close(socket: Long, code: Int, reason: ByteArray) =
    HubSocket.close(socket, code, String(reason, Charsets.UTF_8))
}
