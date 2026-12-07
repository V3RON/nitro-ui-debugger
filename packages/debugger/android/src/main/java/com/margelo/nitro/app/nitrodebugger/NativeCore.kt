package com.margelo.nitro.app.nitrodebugger

import com.facebook.proguard.annotations.DoNotStrip

@DoNotStrip
internal object NativeCore {
  @JvmStatic external fun nativeStart(
    appId: ByteArray,
    stableId: ByteArray,
    name: ByteArray,
    model: ByteArray,
    osVersion: ByteArray,
    avdName: ByteArray?,
    pid: Int,
  )

  @JvmStatic external fun nativeListen()

  @JvmStatic external fun nativeOpened(socket: Long, url: ByteArray): Long

  @JvmStatic external fun nativeText(connection: Long, text: ByteArray)

  @JvmStatic external fun nativeBinary(connection: Long, frame: ByteArray)

  @JvmStatic external fun nativePong(connection: Long, payload: ByteArray)

  @JvmStatic external fun nativeClosed(connection: Long)

  @DoNotStrip @JvmStatic fun connect(url: ByteArray) = HubSocket.connect(String(url, Charsets.UTF_8))

  @DoNotStrip @JvmStatic fun sendText(socket: Long, text: ByteArray) = HubSocket.send(socket, WebSocketConnection.TEXT, text)

  @DoNotStrip @JvmStatic fun sendBinary(socket: Long, frame: ByteArray) = HubSocket.send(socket, WebSocketConnection.BINARY, frame)

  @DoNotStrip @JvmStatic fun sendPing(socket: Long, payload: ByteArray) = HubSocket.send(socket, WebSocketConnection.PING, payload)

  @DoNotStrip @JvmStatic fun close(socket: Long, code: Int, reason: ByteArray) =
    HubSocket.close(socket, code, String(reason, Charsets.UTF_8))
}
