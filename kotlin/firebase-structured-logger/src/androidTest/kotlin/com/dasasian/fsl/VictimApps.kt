package com.dasasian.fsl

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.util.UUID

internal const val DIE = "die"
internal const val REPORT = "report"
internal const val QUIT = "quit"

internal fun folderOfEntries(context: Context, processName: String): File =
    File(context.filesDir, "entries-" + processName.substringAfter(':'))

abstract class VictimApp : BroadcastReceiver() {
    abstract fun die()

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == QUIT) return Process.killProcess(Process.myPid())
        val entries = folderOfEntries(context, android.app.Application.getProcessName()).apply { mkdirs() }
        val dies = intent.action == DIE
        FSL.configure(context, "victim-app", if (dies) "1.0.0" else "2.0.0", Consent.GRANTED) { payload ->
            val half = File(entries, "half")
            half.writeText(payload.toJson())
            half.renameTo(File(entries, "${UUID.randomUUID()}.json"))
        }
        FSL.enableCrashReports(attachments = { report ->
            mapOf("release.txt" to report.labels.getValue("releaseId").encodeToByteArray())
        })
        if (!dies) return
        FSL.setUser("user-1")
        FSL.setLabels(mapOf("store" to "main-street"))
        FSLClient.shared.navigatedTo("Checkout", "/order/:id", listOf("42"))
        FSL.bc.action("tap_pay")
        die()
    }
}

class ThrowingApp : VictimApp() {
    class NoCardReader : Exception("no card reader")

    override fun die() {
        Handler(Looper.getMainLooper()).post { throw NoCardReader() }
    }
}

class FreezingApp : VictimApp() {
    override fun die() {
        waitForAnAnswerThatNeverComes()
    }

    private fun waitForAnAnswerThatNeverComes() = Thread.sleep(600_000)
}

class NativeCrashingApp : VictimApp() {
    override fun die() {
        Handler(Looper.getMainLooper()).post { Os.kill(Process.myPid(), OsConstants.SIGSEGV) }
    }
}
