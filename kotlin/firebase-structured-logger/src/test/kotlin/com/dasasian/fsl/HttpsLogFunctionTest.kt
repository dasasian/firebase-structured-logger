package com.dasasian.fsl

import java.io.IOException
import java.net.ServerSocket
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HttpsLogFunctionTest {
    private val entry = LogPayload("é sent", LogSeverity.WARNING, mapOf("appId" to "example-app"))

    private fun send(function: suspend (LogPayload) -> Unit, payload: LogPayload = entry): Throwable? =
        runCatching { runBlocking { function(payload) } }.exceptionOrNull()

    @Test
    fun theRequestIsAPostOfTheEntryAsJson() {
        LocalServer().use { server ->
            assertNull(send(FSL.httpsLogFunction(server.url)))
            val request = server.received.single()
            assertEquals("POST", request.method)
            assertEquals("/fsl-client-logs", request.path)
            assertEquals("application/json", request.headers["content-type"])
            assertNull(request.headers["authorization"])
            assertEquals("é sent", JSONObject(request.body).getString("message"))
        }
    }

    @Test
    fun tokenAndHeadersAreAskedForEachSendAndAHeaderReplacesFslsOwn() {
        LocalServer().use { server ->
            var asked = 0
            val function = FSL.httpsLogFunction(
                server.url,
                token = { asked += 1; "token-$asked" },
                headers = { mapOf("content-type" to "application/fsl", "X-Firebase-AppCheck" to "check") },
            )
            assertNull(send(function))
            assertNull(send(function))
            assertEquals(listOf("Bearer token-1", "Bearer token-2"), server.received.map { it.headers["authorization"] })
            assertEquals("application/fsl", server.received[0].headers["content-type"])
            assertEquals("check", server.received[0].headers["x-firebase-appcheck"])
        }
    }

    @Test
    fun a400And413RefuseAndEveryOtherNonSuccessWaits() {
        var status = "400 Bad Request"
        LocalServer { status }.use { server ->
            val function = FSL.httpsLogFunction(server.url)
            assertEquals(false, (send(function) as FSL.EntryRefused).tooLarge)
            status = "413 Payload Too Large"
            assertEquals(true, (send(function) as FSL.EntryRefused).tooLarge)
            for (other in listOf("401 Unauthorized", "403 Forbidden", "404 Not Found", "503 Unavailable")) {
                status = other
                assertEquals(other.take(3).toInt(), (send(function) as LogNotAccepted).status)
            }
            status = "302 Found\r\nLocation: ${server.url}"
            val before = server.received.size
            assertEquals(302, (send(function) as LogNotAccepted).status)
            assertEquals(before + 1, server.received.size)
        }
    }

    @Test
    fun whenTheTokenThrowsNothingIsSent() {
        LocalServer().use { server ->
            val function = FSL.httpsLogFunction(server.url, token = { error("signed out") })
            assertTrue(send(function) is IllegalStateException)
            assertEquals(0, server.received.size)
        }
    }

    @Test
    fun anUnreachableServerFails() {
        val port = ServerSocket(0).use { it.localPort }
        assertTrue(send(FSL.httpsLogFunction("http://127.0.0.1:$port/")) is IOException)
    }

    @Test
    fun aServerThatNeverAnswersFails() {
        LocalServer { null }.use { server ->
            assertTrue(send(postingTo(server.url, null, null, 300.milliseconds)) is IOException)
        }
    }

    @Test
    fun aServerThatStopsReadingFails() {
        LocalServer(isReading = false).use { server ->
            val large = LogPayload("large", LogSeverity.WARNING, emptyMap(), attachments = mapOf("a" to ByteArray(30_000_000)))
            assertTrue(send(postingTo(server.url, null, null, 500.milliseconds), large) is IOException)
        }
    }
}
