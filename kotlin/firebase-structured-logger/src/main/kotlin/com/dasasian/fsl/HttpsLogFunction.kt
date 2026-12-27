package com.dasasian.fsl

import java.io.IOException
import java.net.HttpRetryException
import java.net.HttpURLConnection
import java.net.URI
import java.util.TreeMap
import kotlin.time.Duration
import kotlin.time.Duration.Companion.nanoseconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val BYTES_WRITTEN_AT_ONCE = 16 * 1024

internal fun postingTo(
    url: String,
    token: (suspend () -> String?)?,
    headers: (suspend () -> Map<String, String>)?,
    idleAllowed: Duration,
): suspend (LogPayload) -> Unit = { payload ->
    val sent = TreeMap<String, String>(String.CASE_INSENSITIVE_ORDER)
    sent["Content-Type"] = "application/json"
    token?.invoke()?.takeIf { it.isNotEmpty() }?.let { sent["Authorization"] = "Bearer $it" }
    headers?.invoke()?.let(sent::putAll)
    val body = withContext(Dispatchers.Default) { payload.toJson().encodeToByteArray() }
    val status = statusOfPostGivenUpWhenNothingMoves(url, sent, body, idleAllowed)
    if (status == 400 || status == 413) throw FSL.EntryRefused(status.toString(), tooLarge = status == 413)
    if (status !in 200..299) throw LogNotAccepted(status)
}

private suspend fun statusOfPostGivenUpWhenNothingMoves(url: String, headers: Map<String, String>, body: ByteArray, idleAllowed: Duration): Int =
    withContext(Dispatchers.IO) {
        coroutineScope {
            val connection = URI(url).toURL().openConnection() as HttpURLConnection
            var movedAt = System.nanoTime()
            val moved = Any()
            fun moved() = synchronized(moved) { movedAt = System.nanoTime() }
            var gaveUp = false
            val watch = launch(Dispatchers.Default) {
                while (true) {
                    val idle = (System.nanoTime() - synchronized(moved) { movedAt }).nanoseconds
                    if (idle >= idleAllowed) break
                    delay(idleAllowed - idle)
                }
                synchronized(moved) { gaveUp = true }
                connection.disconnect()
            }
            try {
                connection.requestMethod = "POST"
                connection.instanceFollowRedirects = false
                connection.connectTimeout = idleAllowed.inWholeMilliseconds.toInt()
                connection.readTimeout = idleAllowed.inWholeMilliseconds.toInt()
                connection.doOutput = true
                headers.forEach(connection::setRequestProperty)
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { output ->
                    var written = 0
                    while (written < body.size) {
                        val length = minOf(BYTES_WRITTEN_AT_ONCE, body.size - written)
                        output.write(body, written, length)
                        written += length
                        moved()
                    }
                }
                moved()
                try {
                    connection.responseCode
                } catch (refusedToRetry: HttpRetryException) {
                    refusedToRetry.responseCode()
                }
            } catch (failure: IOException) {
                if (synchronized(moved) { gaveUp }) throw IOException("The server did not answer in time", failure)
                throw failure
            } finally {
                watch.cancel()
                connection.disconnect()
            }
        }
    }
