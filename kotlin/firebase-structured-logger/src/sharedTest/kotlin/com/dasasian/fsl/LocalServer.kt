package com.dasasian.fsl

import java.io.Closeable
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

class ReceivedRequest(val method: String, val path: String, val headers: Map<String, String>, val body: String)

/**
 * An HTTP server on this machine. `answer` gives the status line's rest and more header lines, or
 * `null` to say nothing. With `isReading` false it takes a connection and reads nothing.
 */
class LocalServer(
    private val isReading: Boolean = true,
    private val answer: (ReceivedRequest) -> String? = { "200 OK" },
) : Closeable {
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val open = CopyOnWriteArrayList<Socket>()
    val received = CopyOnWriteArrayList<ReceivedRequest>()
    val url = "http://127.0.0.1:${socket.localPort}/fsl-client-logs"

    init {
        thread(isDaemon = true) {
            while (!socket.isClosed) {
                val client = runCatching { socket.accept() }.getOrNull() ?: break
                open += client
                if (isReading) thread(isDaemon = true) { runCatching { serve(client) } }
            }
        }
    }

    private fun serve(client: Socket) {
        val input = client.getInputStream().buffered()
        val request = line(input).split(" ")
        val headers = LinkedHashMap<String, String>()
        while (true) {
            val header = line(input)
            if (header.isEmpty()) break
            headers[header.substringBefore(':').lowercase()] = header.substringAfter(':').trim()
        }
        val length = headers["content-length"]?.toInt() ?: 0
        val body = ByteArray(length)
        var read = 0
        while (read < length) read += input.read(body, read, length - read).also { require(it >= 0) }
        val received = ReceivedRequest(request[0], request[1], headers, body.decodeToString())
        this.received += received
        val status = answer(received) ?: return
        client.getOutputStream().write("HTTP/1.1 $status\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encodeToByteArray())
        client.getOutputStream().flush()
        client.close()
    }

    private fun line(input: InputStream): String {
        val text = StringBuilder()
        while (true) {
            val next = input.read()
            if (next < 0 || next == '\n'.code) return text.toString().trimEnd('\r')
            text.append(next.toChar())
        }
    }

    override fun close() {
        socket.close()
        open.forEach { runCatching { it.close() } }
    }
}
