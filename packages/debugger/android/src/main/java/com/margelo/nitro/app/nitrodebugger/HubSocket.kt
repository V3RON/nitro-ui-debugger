package com.margelo.nitro.app.nitrodebugger

import android.content.SharedPreferences
import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val SAVED_URL = "hubUrl"
private const val RETRY_MILLIS = 2_000L
// SPEC-GAP: §6.2 gives no time limit for one attempt. It covers resolving, connecting and upgrading.
private const val ATTEMPT_MILLIS = 5_000L
/** How long a closing socket may take to send its close frame and hear the answer. */
private const val CLOSE_MILLIS = 1_000L

/**
 * The one socket of the process (SPEC §5.1, §6.2): 2 s reconnects and the saved hub URL.
 *
 * All state lives on one thread, and so does every call into the core, so no lock is held anywhere
 * near one. [send] only reads [current] and queues, so the core may call it under its own lock.
 */
internal object HubSocket : WebSocketConnection.Listener {
  private val queue = Executors.newSingleThreadScheduledExecutor { task ->
    Thread(task, "nitro-debugger-socket").apply { isDaemon = true }
  }
  private lateinit var preferences: SharedPreferences

  /** Where to be connected; null until someone says. */
  private var url: String? = null
  /** The socket that is connecting or open; null between retries. */
  @Volatile private var current: WebSocketConnection? = null
  private var lastId = 0L
  /** Counts retries scheduled and sockets opened, so that a stale retry does nothing. */
  private var retry = 0L
  /** The last failure to connect, so an absent hub is not reported every 2 s. */
  private var lastFailure: String? = null

  /** Connects to the URL saved by an earlier run, if there is one. */
  fun start(preferences: SharedPreferences) {
    this.preferences = preferences
    post { preferences.getString(SAVED_URL, null)?.let(::connectOnQueue) }
  }

  /** The core's connector: saves `url` and keeps a socket to it, replacing one to another URL. */
  fun connect(url: String) = post { connectOnQueue(url) }

  /** Queues a frame. The link keeps writing until the core has heard of a close, so stale ids are ignored. */
  fun send(socket: Long, opcode: Int, payload: ByteArray) {
    val connection = current ?: return
    if (connection.id == socket) connection.send(opcode, payload)
  }

  fun close(socket: Long, code: Int, reason: String) = post {
    val connection = current
    if (connection != null && connection.id == socket) lost(connection, "closed with $code $reason", code, reason)
  }

  override fun opened(connection: WebSocketConnection) = post {
    if (connection.dropped) return@post
    lastFailure = null
    // Sends `Device.hello`. 0 means the core closed the socket again.
    connection.core = NativeCore.nativeOpened(connection.id, connection.url.utf8())
    if (connection.core != 0L) Log.i(LOG_TAG, "connected to ${connection.url}")
  }

  override fun text(connection: WebSocketConnection, bytes: ByteArray) = post {
    if (!connection.dropped) NativeCore.nativeText(connection.core, bytes)
  }

  override fun binary(connection: WebSocketConnection, bytes: ByteArray) = post {
    if (!connection.dropped) NativeCore.nativeBinary(connection.core, bytes)
  }

  override fun pong(connection: WebSocketConnection, payload: ByteArray) = post {
    if (!connection.dropped) NativeCore.nativePong(connection.core, payload)
  }

  override fun ended(connection: WebSocketConnection, why: String) = post { lost(connection, why) }

  private fun connectOnQueue(target: String) {
    if (!WebSocketConnection.accepts(target)) {
      Log.w(LOG_TAG, "not a ws:// URL: $target")
      return
    }
    // Already open or on its way there. Every reload asks again (SPEC §6.3).
    if (target == url && current != null) return
    preferences.edit().putString(SAVED_URL, target).apply()
    url = target
    lastFailure = null
    current?.let { drop(it, WebSocketConnection.GOING_AWAY, "another hub") }
    open()
  }

  private fun open() {
    retry++
    val connection = WebSocketConnection(++lastId, url ?: return, ATTEMPT_MILLIS.toInt(), this)
    current = connection
    connection.start()
    schedule(ATTEMPT_MILLIS) {
      if (current === connection && connection.core == 0L) lost(connection, "no answer in ${ATTEMPT_MILLIS / 1000} s")
    }
  }

  /** Closes a socket and tells the core. Does not reconnect. */
  private fun drop(connection: WebSocketConnection, code: Int, reason: String) {
    if (connection.dropped) return
    connection.dropped = true
    if (current === connection) current = null
    if (connection.core == 0L) {
      connection.abort()
    } else {
      connection.close(code, reason)
      schedule(CLOSE_MILLIS) { connection.abort() }
      // Releases the core's hold on the transport, and the link's.
      NativeCore.nativeClosed(connection.core)
    }
  }

  /** A socket ended on its own: try again in 2 s (SPEC §6.2). */
  private fun lost(
    connection: WebSocketConnection,
    why: String,
    code: Int = WebSocketConnection.GOING_AWAY,
    reason: String = "",
  ) {
    if (connection.dropped) return
    val wasCurrent = current === connection
    val wasOpen = connection.core != 0L
    if (wasOpen || why != lastFailure) {
      Log.i(LOG_TAG, "${if (wasOpen) "lost" else "cannot reach"} ${connection.url}: $why")
      lastFailure = if (wasOpen) null else why
    }
    drop(connection, code, reason)
    if (!wasCurrent) return
    val ticket = ++retry
    schedule(RETRY_MILLIS) { if (ticket == retry && current == null) open() }
  }

  private fun post(task: () -> Unit) {
    queue.execute(guarded(task))
  }

  private fun schedule(delayMillis: Long, task: () -> Unit) {
    queue.schedule(guarded(task), delayMillis, TimeUnit.MILLISECONDS)
  }

  /** An executor swallows what a task throws; a debugger must not take the app down either. */
  private fun guarded(task: () -> Unit) = Runnable {
    try {
      task()
    } catch (error: Throwable) {
      Log.e(LOG_TAG, "socket task failed", error)
    }
  }
}
