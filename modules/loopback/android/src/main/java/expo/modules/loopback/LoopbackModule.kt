package expo.modules.loopback

import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

// Catches the redirect at the end of an OAuth sign-in: a web server that only
// this phone can reach, open just while the browser is signing in.
class LoopbackModule : Module() {
  private val lock = Any()
  private var server: ServerSocket? = null
  private var pending: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("KatNotesLoopback")

    // Start listening on a free port and return it.
    AsyncFunction("start") {
      close("Sign-in was started again.")
      val s = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
      synchronized(lock) { server = s }
      s.localPort
    }

    // Resolves with the request target ("/?code=…&state=…") of the redirect.
    AsyncFunction("waitForRedirect") { promise: Promise ->
      val s = synchronized(lock) {
        val current = server
        if (current != null && pending == null) {
          pending = promise
          current
        } else null
      }
      if (s == null) {
        promise.reject(CodedException("ERR_LOOPBACK", "Not listening for a sign-in.", null))
      } else {
        thread(isDaemon = true, name = "katnotes-loopback") { accept(s) }
      }
    }

    AsyncFunction("stop") { close("Sign-in was cancelled.") }

    OnDestroy { close("The app was closed.") }
  }

  private fun accept(s: ServerSocket) {
    try {
      while (true) {
        val client = s.accept()
        // Browsers open spare connections that send nothing, so none may
        // hold up the others.
        thread(isDaemon = true) {
          try {
            client.use { answer(it) }
          } catch (_: IOException) {
          }
        }
      }
    } catch (_: IOException) {
      // The socket was closed.
    }
  }

  private fun answer(client: Socket) {
    client.soTimeout = 10_000
    val target = readTarget(client) ?: return
    val query = target.substringAfter('?', "")
    val isRedirect = query.split('&').any { it.startsWith("state=") }
    val body = if (isRedirect) PAGE else "Not found"
    val head = "HTTP/1.1 ${if (isRedirect) "200 OK" else "404 Not Found"}\r\n" +
      "Content-Type: text/html; charset=utf-8\r\n" +
      "Content-Length: ${body.toByteArray().size}\r\n" +
      "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n"
    client.getOutputStream().apply {
      write((head + body).toByteArray())
      flush()
    }
    if (!isRedirect) return
    val p = synchronized(lock) { pending.also { pending = null } }
    p?.resolve(target)
  }

  // The path and query of "GET /?code=… HTTP/1.1". Reads the headers to their
  // end, as closing a socket with unread input can drop the answer.
  private fun readTarget(client: Socket): String? {
    val input = client.getInputStream().buffered()
    val text = StringBuilder()
    while (text.length < MAX_REQUEST) {
      val c = input.read()
      if (c < 0) break
      text.append(c.toChar())
      if (text.endsWith("\r\n\r\n")) break
    }
    val parts = text.lineSequence().first().split(' ')
    return if (parts.size == 3 && parts[0] == "GET") parts[1] else null
  }

  private fun close(reason: String) {
    val (s, p) = synchronized(lock) {
      Pair(server, pending).also {
        server = null
        pending = null
      }
    }
    try {
      s?.close()
    } catch (_: IOException) {
    }
    p?.reject(CodedException("ERR_LOOPBACK", reason, null))
  }

  private companion object {
    const val MAX_REQUEST = 64 * 1024
    const val PAGE = "<!doctype html><meta name=viewport content='width=device-width'>" +
      "<title>KatNotes</title><body style='font:18px sans-serif;padding:2em'>" +
      "<h2>Return to KatNotes</h2><p>Close this page to finish signing in."
  }
}
