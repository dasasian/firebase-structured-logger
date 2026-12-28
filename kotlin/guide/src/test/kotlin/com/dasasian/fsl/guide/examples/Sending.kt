package com.dasasian.fsl.guide.examples.sending

import android.content.Context
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL
import com.dasasian.fsl.LogPayload
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

suspend fun sendToTheLogServer(payload: LogPayload) = withContext(Dispatchers.IO) {
    val connection = URL("https://api.example.com/fsl-client-logs").openConnection() as HttpURLConnection
    connection.connectTimeout = 60_000
    connection.readTimeout = 60_000
    connection.doOutput = true
    connection.setRequestProperty("Content-Type", "application/json")
    connection.outputStream.use { it.write(payload.toJson().encodeToByteArray()) }
    val status = connection.responseCode
    connection.disconnect()
    if (status == 422) throw FSL.EntryRefused("422")
    if (status == 413) throw FSL.EntryRefused("413", tooLarge = true)
    if (status !in 200..299) throw IOException("the log server answered $status")
}

fun setUpLoggingToTheLogServer(context: Context) {
    FSL.configure(context, "my-app", "1.0+1", Consent.PENDING, logFunction = ::sendToTheLogServer)
}
