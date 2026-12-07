package com.margelo.nitro.app.nitrodebugger

import android.content.SharedPreferences
import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val SAVED_URL = "hubUrl"
private const val RETRY_MILLIS = 2_000L
private const val ATTEMPT_MILLIS = 5_000L
private const val CLOSE_MILLIS = 1_000L

internal object HubSocket : WebSocketConnection.Listener {
  private val queue = Executors.newSingleThreadScheduledExecutor { task ->
    Thread(task, "nitro-debugger-socket").apply { isDaemon = true }
  }
  private lateinit var preferences: SharedPreferences

  private var url: String? = null
  @Volatile private var current: WebSocketConnection? = null
  private var lastId = 0L
  private var retry = 0L
  private var lastFailure: String? = null

  fun start(preferences: SharedPreferences) {
    this.preferences = preferences
    post { preferences.getString(SAVED_URL, null)?.let(::connectOnQueue) }
  }

  fun connect(url: String) = post { connectOnQueue(url) }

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

  private fun drop(connection: WebSocketConnection, code: Int, reason: String) {
    if (connection.dropped) return
    connection.dropped = true
    if (current === connection) current = null
    if (connection.core == 0L) {
      connection.abort()
    } else {
      connection.close(code, reason)
      schedule(CLOSE_MILLIS) { connection.abort() }
      NativeCore.nativeClosed(connection.core)
    }
  }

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

  private fun guarded(task: () -> Unit) = Runnable {
    try {
      task()
    } catch (error: Throwable) {
      Log.e(LOG_TAG, "socket task failed", error)
    }
  }
}
