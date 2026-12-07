package com.margelo.nitro.app.spikedebug

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.util.Log
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.OutputStream
import java.net.Socket
import java.net.URI
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

/** Android side of the spike: starts before JS, owns the WebSocket for the whole process. */
object DebugStartup : NitroActivityInitializer {
  init {
    System.loadLibrary("NitroUIRuntime")
  }

  @JvmStatic external fun nativeInstall()
  @JvmStatic external fun nativeMark(what: String)
  @JvmStatic external fun nativeSetIdentity(json: String)
  @JvmStatic external fun nativeOnOpen(connectionId: String)
  @JvmStatic external fun nativeOnText(text: String)
  @JvmStatic external fun nativeOnBinary(bytes: ByteArray)
  @JvmStatic external fun nativeOnClosed()

  private var started = false
  private lateinit var prefs: SharedPreferences
  private val lock = Any()
  private var socket: MiniWebSocket? = null
  private var url: String? = null

  override fun onCreate(activity: NitroActivity) {
    if (started) {
      nativeMark("activityInitializer again (Activity recreated)")
      return
    }
    started = true
    nativeInstall()
    nativeMark("activityInitializer (Android)")
    prefs = activity.applicationContext.getSharedPreferences("spike-debug", Context.MODE_PRIVATE)
    val identity = identity(activity)
    nativeSetIdentity(identity)
    Log.i("SPIKE", "identity $identity")
    prefs.getString("hubURL", null)?.let {
      nativeMark("connecting from saved URL before JS")
      connect(it, "saved")
    }
  }

  @JvmStatic fun connectFromNative(url: String) = connect(url, "js")

  @JvmStatic fun sendText(text: String) {
    socket?.send(1, text.toByteArray(Charsets.UTF_8))
  }

  @JvmStatic fun sendBinary(bytes: ByteArray) {
    socket?.send(2, bytes)
  }

  private fun connect(target: String, reason: String) {
    synchronized(lock) {
      if (target == url && socket != null) {
        nativeMark("connect ignored, already on $target")
        return
      }
      prefs.edit().putString("hubURL", target).apply()
      url = target
      socket?.close()
      nativeMark("connecting ($reason) to $target")
      val next = MiniWebSocket(URI(target))
      socket = next
      next.start()
    }
  }

  private fun onClosed(closed: MiniWebSocket, why: String) {
    synchronized(lock) {
      if (socket !== closed) return
      socket = null
    }
    nativeOnClosed()
    nativeMark("socket closed: $why")
    val target = url ?: return
    Thread {
      Thread.sleep(2000)
      synchronized(lock) { if (socket == null && url == target) url = null }
      connect(target, "retry")
    }.start()
  }

  private fun property(name: String): String? {
    // Two ways to read a system property; the spike reports which one works.
    val viaReflection = runCatching {
      Class.forName("android.os.SystemProperties").getMethod("get", String::class.java).invoke(null, name) as String
    }.getOrNull()
    return viaReflection?.takeIf { it.isNotEmpty() }
  }

  private fun getprop(name: String): String? = runCatching {
    Runtime.getRuntime().exec(arrayOf("getprop", name)).inputStream.bufferedReader().readText().trim()
  }.getOrNull()?.takeIf { it.isNotEmpty() }

  private fun identity(context: Context): String {
    val json = JSONObject()
    json.put("platform", "android")
    json.put("ANDROID_ID", Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID))
    json.put("avdName.reflection", property("ro.boot.qemu.avd_name") ?: JSONObject.NULL)
    json.put("avdName.getprop", getprop("ro.boot.qemu.avd_name") ?: JSONObject.NULL)
    json.put("kernelAvdName.getprop", getprop("ro.kernel.qemu.avd_name") ?: JSONObject.NULL)
    json.put("qemu.getprop", getprop("ro.boot.qemu") ?: JSONObject.NULL)
    json.put("serialno.getprop", getprop("ro.serialno") ?: JSONObject.NULL)
    json.put("model", Build.MODEL)
    json.put("device", Build.DEVICE)
    json.put("product", Build.PRODUCT)
    json.put("hardware", Build.HARDWARE)
    json.put("sdk", Build.VERSION.SDK_INT)
    json.put("packageName", context.packageName)
    json.put("pid", android.os.Process.myPid())
    return json.toString()
  }

  /** Just enough RFC 6455 for the spike: text and binary frames, ping/pong, close. */
  private class MiniWebSocket(private val uri: URI) {
    private val writer = Executors.newSingleThreadExecutor()
    private val random = SecureRandom()
    @Volatile private var output: OutputStream? = null
    @Volatile private var socket: Socket? = null
    @Volatile private var closed = false

    fun start() {
      Thread({ run() }, "spike-debug-socket").start()
    }

    fun close() {
      closed = true
      runCatching { socket?.close() }
      writer.shutdown()
    }

    fun send(opcode: Int, payload: ByteArray) {
      if (closed) return
      writer.execute {
        val out = output ?: return@execute
        runCatching { writeFrame(out, opcode, payload) }
      }
    }

    private fun run() {
      try {
        val port = if (uri.port == -1) 80 else uri.port
        val s = Socket(uri.host, port)
        socket = s
        s.tcpNoDelay = true
        val out = s.getOutputStream()
        val input = DataInputStream(s.getInputStream().buffered())
        val key = Base64.encodeToString(ByteArray(16).also(random::nextBytes), Base64.NO_WRAP)
        val request = "GET ${uri.rawPath} HTTP/1.1\r\nHost: ${uri.host}:$port\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          "Sec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\n\r\n"
        out.write(request.toByteArray())
        out.flush()
        val status = readLine(input)
        while (readLine(input).isNotEmpty()) Unit
        if (!status.contains(" 101 ")) throw IllegalStateException("handshake failed: $status")
        output = out
        nativeOnOpen(UUID.randomUUID().toString())
        readLoop(input, out)
        onClosed(this, "peer closed")
      } catch (error: Throwable) {
        onClosed(this, error.toString())
      }
    }

    private fun readLine(input: DataInputStream): String {
      val bytes = ByteArrayOutputStream()
      while (true) {
        val b = input.read()
        if (b == -1) throw IllegalStateException("eof in headers")
        if (b == '\n'.code) break
        if (b != '\r'.code) bytes.write(b)
      }
      return bytes.toString("UTF-8")
    }

    private fun readLoop(input: DataInputStream, out: OutputStream) {
      val message = ByteArrayOutputStream()
      var messageOpcode = 0
      while (!closed) {
        val b0 = input.readUnsignedByte()
        val b1 = input.readUnsignedByte()
        val fin = b0 and 0x80 != 0
        val opcode = b0 and 0x0f
        var length = (b1 and 0x7f).toLong()
        if (length == 126L) length = input.readUnsignedShort().toLong()
        else if (length == 127L) length = input.readLong()
        val mask = if (b1 and 0x80 != 0) ByteArray(4).also(input::readFully) else null
        val payload = ByteArray(length.toInt()).also(input::readFully)
        if (mask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
        when (opcode) {
          0x8 -> return
          0x9 -> send(0xA, payload)
          0xA -> Unit
          else -> {
            if (opcode != 0) messageOpcode = opcode
            message.write(payload)
            if (fin) {
              val bytes = message.toByteArray()
              message.reset()
              if (messageOpcode == 1) nativeOnText(String(bytes, Charsets.UTF_8)) else nativeOnBinary(bytes)
            }
          }
        }
      }
    }

    private fun writeFrame(out: OutputStream, opcode: Int, payload: ByteArray) {
      val header = ByteArrayOutputStream()
      header.write(0x80 or opcode)
      val size = payload.size
      when {
        size < 126 -> header.write(0x80 or size)
        size < 65536 -> { header.write(0x80 or 126); header.write(size shr 8); header.write(size and 0xff) }
        else -> { header.write(0x80 or 127); for (shift in 56 downTo 0 step 8) header.write(((size.toLong() shr shift) and 0xff).toInt()) }
      }
      val mask = ByteArray(4).also(random::nextBytes)
      header.write(mask)
      val masked = ByteArray(size) { i -> (payload[i].toInt() xor mask[i % 4].toInt()).toByte() }
      out.write(header.toByteArray())
      out.write(masked)
      out.flush()
    }
  }
}
