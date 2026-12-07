package com.margelo.nitro.app.nitrodebugger

import android.util.Base64
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.LinkedBlockingQueue

/** A frame above this closes the socket with 1009 (SPEC §5.1; `kMaxFrameBytes` in cpp/core). */
private const val MAX_MESSAGE_BYTES = 16 * 1024 * 1024
private const val MAX_HANDSHAKE_BYTES = 16 * 1024
private const val CLOSE_DRAIN_MILLIS = 1_000L

/**
 * One RFC 6455 client socket, from dialing until it is gone: no extensions, no subprotocols, `ws://`
 * only (SPEC §5.1). A thread dials and then reads; another writes, so [send] never blocks and
 * frames go out in the order they were queued, pings included (SPEC §5.4).
 */
internal class WebSocketConnection(
  val id: Long,
  val url: String,
  private val connectTimeoutMillis: Int,
  private val listener: Listener,
) {
  /** Called on this connection's threads. */
  interface Listener {
    fun opened(connection: WebSocketConnection)
    fun text(connection: WebSocketConnection, bytes: ByteArray)
    fun binary(connection: WebSocketConnection, bytes: ByteArray)
    fun pong(connection: WebSocketConnection, payload: ByteArray)
    fun ended(connection: WebSocketConnection, why: String)
  }

  /** The core's id of this socket, 0 until it opens. The owner's, as is [dropped]. */
  var core = 0L
  var dropped = false

  private class Frame(val opcode: Int, val payload: ByteArray)

  private val outbox = LinkedBlockingQueue<Frame>()
  private val random = SecureRandom()
  @Volatile private var socket: Socket? = null
  @Volatile private var aborted = false
  /** Set once a close frame is queued: nothing may follow it. Guarded by `outbox`. */
  private var closing = false
  private var writer: Thread? = null

  fun start() {
    Thread(::run, "nitro-debugger-read").apply { isDaemon = true }.start()
  }

  fun send(opcode: Int, payload: ByteArray) {
    synchronized(outbox) {
      if (!closing) outbox.add(Frame(opcode, payload))
    }
  }

  /** Queues a close frame after everything sent so far. */
  fun close(code: Int, reason: String) {
    // 1005 stands for "no code" and is never put on the wire.
    val payload = if (code == NO_STATUS) {
      ByteArray(0)
    } else {
      // A control frame holds 125 bytes. Cutting inside a character would make the reason invalid UTF-8.
      var text = reason
      while (text.utf8().size > 123) text = text.dropLast(1)
      byteArrayOf((code shr 8).toByte(), code.toByte()) + text.utf8()
    }
    synchronized(outbox) {
      if (closing) return
      closing = true
      outbox.add(Frame(CLOSE, payload))
    }
  }

  /** Drops the socket without a close frame, also while it is still dialing. */
  fun abort() {
    aborted = true
    synchronized(outbox) {
      closing = true
      outbox.add(Frame(STOP_WRITING, ByteArray(0)))
    }
    runCatching { socket?.close() }
  }

  private fun run() {
    try {
      val uri = URI(url)
      val port = if (uri.port == -1) 80 else uri.port
      val dialed = dial(uri.host, port)
      val input = DataInputStream(BufferedInputStream(dialed.getInputStream(), 64 * 1024))
      upgrade(dialed, input, uri, port)
      dialed.soTimeout = 0
      writer = Thread({ write(dialed) }, "nitro-debugger-write").apply {
        isDaemon = true
        start()
      }
      listener.opened(this)
      listener.ended(this, read(dialed, input))
    } catch (error: EOFException) {
      listener.ended(this, "the connection ended")
    } catch (error: Throwable) {
      listener.ended(this, error.message ?: error.javaClass.simpleName)
    } finally {
      abort()
    }
  }

  /** Tries each address of `host`: `localhost` has two, and `adb reverse` need not listen on both. */
  private fun dial(host: String, port: Int): Socket {
    var failure: IOException? = null
    for (address in InetAddress.getAllByName(host)) {
      val next = Socket()
      socket = next
      // `abort` sets the flag before it reads `socket`, so one of the two closes this.
      if (aborted) {
        next.close()
        break
      }
      try {
        next.connect(InetSocketAddress(address, port), connectTimeoutMillis)
        next.tcpNoDelay = true
        next.soTimeout = connectTimeoutMillis
        return next
      } catch (error: IOException) {
        runCatching { next.close() }
        failure = error
      }
    }
    throw failure ?: IOException("aborted")
  }

  private fun upgrade(dialed: Socket, input: DataInputStream, uri: URI, port: Int) {
    val key = Base64.encodeToString(ByteArray(16).also(random::nextBytes), Base64.NO_WRAP)
    val path = uri.rawPath.ifEmpty { "/" } + (uri.rawQuery?.let { "?$it" } ?: "")
    val request = "GET $path HTTP/1.1\r\n" +
      "Host: ${uri.host}:$port\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "Sec-WebSocket-Key: $key\r\n" +
      "Sec-WebSocket-Version: 13\r\n\r\n"
    dialed.getOutputStream().write(request.utf8())
    var budget = MAX_HANDSHAKE_BYTES
    fun line(): String {
      val bytes = ByteArrayOutputStream()
      while (true) {
        val byte = input.read()
        if (byte == -1) throw EOFException()
        if (budget-- == 0) throw IOException("the handshake response is too long")
        if (byte == '\n'.code) break
        if (byte != '\r'.code) bytes.write(byte)
      }
      return bytes.toString("ISO-8859-1")
    }
    val status = line()
    if (status.split(' ').getOrNull(1) != "101") throw IOException("the hub refused the upgrade: $status")
    var accept: String? = null
    while (true) {
      val header = line()
      if (header.isEmpty()) break
      if (header.substringBefore(':').equals("Sec-WebSocket-Accept", ignoreCase = true)) {
        accept = header.substringAfter(':').trim()
      }
    }
    val digest = MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8())
    if (accept != Base64.encodeToString(digest, Base64.NO_WRAP)) throw IOException("a wrong Sec-WebSocket-Accept")
  }

  /** Reads frames until the socket is over, and says why. */
  private fun read(dialed: Socket, input: DataInputStream): String {
    /** The opcode of the fragmented message being collected, or 0. */
    var fragmented = 0
    val fragments = ByteArrayOutputStream()
    while (true) {
      val first = input.readUnsignedByte()
      val second = input.readUnsignedByte()
      val final = first and 0x80 != 0
      val opcode = first and 0x0F
      var length = (second and 0x7F).toLong()
      if (length == 126L) length = input.readUnsignedShort().toLong()
      else if (length == 127L) length = input.readLong()
      // No extension was offered, and a server never masks.
      if (first and 0x70 != 0 || second and 0x80 != 0) return fail(dialed, input, PROTOCOL_ERROR, "a malformed frame")
      val control = opcode >= CLOSE
      if (control && (!final || length < 0 || length > 125)) return fail(dialed, input, PROTOCOL_ERROR, "a malformed control frame")
      // Checked before the payload is allocated.
      if (length < 0 || length > MAX_MESSAGE_BYTES - fragments.size()) return fail(dialed, input, TOO_BIG, "message too big")
      val payload = ByteArray(length.toInt())
      input.readFully(payload)
      when (opcode) {
        CLOSE -> return closed(payload)
        PING -> send(PONG, payload)
        PONG -> listener.pong(this, payload)
        TEXT, BINARY -> {
          if (fragmented != 0) return fail(dialed, input, PROTOCOL_ERROR, "a message inside a fragmented one")
          if (final) {
            deliver(opcode, payload)
          } else {
            fragmented = opcode
            fragments.write(payload)
          }
        }
        CONTINUATION -> {
          if (fragmented == 0) return fail(dialed, input, PROTOCOL_ERROR, "a continuation of nothing")
          fragments.write(payload)
          if (final) {
            deliver(fragmented, fragments.toByteArray())
            fragmented = 0
            fragments.reset()
          }
        }
        else -> return fail(dialed, input, PROTOCOL_ERROR, "an unknown opcode $opcode")
      }
    }
  }

  private fun deliver(opcode: Int, message: ByteArray) {
    if (opcode == TEXT) listener.text(this, message) else listener.binary(this, message)
  }

  /** The peer's close frame: answered with its code, unless ours went first. */
  private fun closed(payload: ByteArray): String {
    val code = if (payload.size >= 2) ((payload[0].toInt() and 0xFF) shl 8) or (payload[1].toInt() and 0xFF) else NO_STATUS
    close(code, "")
    writer?.join(CLOSE_DRAIN_MILLIS)
    val reason = if (payload.size > 2) String(payload, 2, payload.size - 2, Charsets.UTF_8) else ""
    return "close code $code $reason".trim()
  }

  /** Closes with `code`, then reads what is still coming, so that closing does not reset the connection first. */
  private fun fail(dialed: Socket, input: InputStream, code: Int, why: String): String {
    close(code, why)
    runCatching {
      val deadline = System.nanoTime() + CLOSE_DRAIN_MILLIS * 1_000_000
      dialed.soTimeout = CLOSE_DRAIN_MILLIS.toInt()
      val sink = ByteArray(64 * 1024)
      while (System.nanoTime() < deadline && input.read(sink) != -1) Unit
    }
    return "closed with $code $why"
  }

  private fun write(dialed: Socket) {
    try {
      val output = dialed.getOutputStream()
      while (true) {
        val frame = outbox.take()
        if (frame.opcode == STOP_WRITING) return
        output.write(encode(frame.opcode, frame.payload))
        if (frame.opcode == CLOSE) {
          dialed.shutdownOutput()
          return
        }
      }
    } catch (error: Throwable) {
      // The reader wakes up with an error and reports it.
      runCatching { dialed.close() }
    }
  }

  /** One final, masked frame, in one buffer so that it leaves in one write. */
  private fun encode(opcode: Int, payload: ByteArray): ByteArray {
    val size = payload.size
    val header = when {
      size < 126 -> 2
      size < 65_536 -> 4
      else -> 10
    }
    val frame = ByteArray(header + 4 + size)
    frame[0] = (0x80 or opcode).toByte()
    when (header) {
      2 -> frame[1] = (0x80 or size).toByte()
      4 -> {
        frame[1] = (0x80 or 126).toByte()
        frame[2] = (size shr 8).toByte()
        frame[3] = size.toByte()
      }
      else -> {
        frame[1] = (0x80 or 127).toByte()
        for (i in 0 until 8) frame[2 + i] = (size.toLong() shr (56 - 8 * i)).toByte()
      }
    }
    val mask = ByteArray(4).also(random::nextBytes)
    mask.copyInto(frame, header)
    for (i in 0 until size) frame[header + 4 + i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
    return frame
  }

  companion object {
    private const val CONTINUATION = 0x0
    const val TEXT = 0x1
    const val BINARY = 0x2
    private const val CLOSE = 0x8
    const val PING = 0x9
    private const val PONG = 0xA
    private const val STOP_WRITING = -1

    const val GOING_AWAY = 1001
    private const val PROTOCOL_ERROR = 1002
    private const val NO_STATUS = 1005
    private const val TOO_BIG = 1009

    // SPEC-GAP: §5.1 defines `ws://` only; iOS also takes `wss://`, this client has no TLS.
    fun accepts(url: String): Boolean = runCatching {
      val uri = URI(url)
      uri.scheme.equals("ws", ignoreCase = true) && !uri.host.isNullOrEmpty()
    }.getOrDefault(false)
  }
}
