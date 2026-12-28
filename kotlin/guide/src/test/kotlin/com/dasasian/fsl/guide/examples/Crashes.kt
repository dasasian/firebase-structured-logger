package com.dasasian.fsl.guide.examples.crashes

import android.content.Context
import com.dasasian.fsl.FSL
import java.io.File

fun startCrashReports(context: Context) {
    val logs = File(context.filesDir, "logs")
    val logOfThisRun = "${System.currentTimeMillis()}.txt"
    FSL.setLabels(mapOf("logFile" to logOfThisRun))
    FSL.enableCrashReports(attachments = { report ->
        val log = report.labels["logFile"]?.let { File(logs, it) }
        if (log != null && log.isFile) mapOf("log.txt" to log.readBytes()) else emptyMap()
    })
}
