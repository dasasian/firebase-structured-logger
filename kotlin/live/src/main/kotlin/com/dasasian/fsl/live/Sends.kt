package com.dasasian.fsl.live

import com.dasasian.fsl.FSL
import com.dasasian.fsl.LogPayload
import java.net.HttpURLConnection
import java.net.URI
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal class NotSent(status: Int) : Exception("not sent: $status")

/**
 * What became of the sends of this start. The first attempt of the late entry fails, as a send does
 * when the phone is offline, so that it waits on the disk for the next start.
 */
internal class Sends(private val settings: Settings) {
    @Volatile
    var delivered = 0
        private set

    @Volatile
    var failed = 0
        private set

    @Volatile
    var wasTheLateEntryHeldBack = false
        private set

    private val deliver: suspend (LogPayload) -> Unit = when (settings.form) {
        ReceiverForm.CALLABLE -> ::postToCallable
        ReceiverForm.PLAIN -> FSL.httpsLogFunction(settings.url, token = { settings.token })
    }

    val logFunction: suspend (LogPayload) -> Unit = { payload ->
        if (payload.message == settings.lateMessage && !settings.isRestart) {
            wasTheLateEntryHeldBack = true
            throw NotSent(0)
        }
        try {
            deliver(payload)
            delivered += 1
        } catch (failure: Exception) {
            failed += 1
            throw failure
        }
    }

    private suspend fun postToCallable(payload: LogPayload) = withContext(Dispatchers.IO) {
        val connection = URI(settings.url).toURL().openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        val body = JSONObject(mapOf("data" to payload.jsonObject)).toString()
        connection.outputStream.use { it.write(body.encodeToByteArray()) }
        val status = connection.responseCode
        connection.disconnect()
        if (status !in 200..299) throw NotSent(status)
    }
}
