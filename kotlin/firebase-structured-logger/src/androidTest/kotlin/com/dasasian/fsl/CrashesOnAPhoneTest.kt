package com.dasasian.fsl

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Intent
import android.os.Build
import android.util.Base64
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import com.dasasian.fsl.android.folderOfRunRecords
import com.dasasian.fsl.android.folderOfWaitingEntries
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CrashesOnAPhoneTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val activities = context.getSystemService(ActivityManager::class.java)

    @Test
    fun anUncaughtErrorArrivesOnceAtTheNextStart() {
        val entry = dieAndStartAgain(ThrowingApp::class.java, ":throws", ApplicationExitInfo.REASON_CRASH)
        val error = entry.getJSONObject("jsonPayload").getJSONObject("error")
        assertEquals("The app crashed", entry.getString("message"))
        assertEquals("ThrowingApp.NoCardReader", entry.labels().getString("errorType"))
        assertEquals("crash", entry.labels().getString("errorCategory"))
        assertEquals("no card reader", error.getString("message"))
        assertTrue(error.getString("stack").startsWith("com.dasasian.fsl.ThrowingApp\$NoCardReader: no card reader\n\tat "))
    }

    @Test
    fun aFreezeArrivesOnceAtTheNextStart() {
        val entry = dieAndStartAgain(FreezingApp::class.java, ":freezes", ApplicationExitInfo.REASON_ANR)
        val error = entry.getJSONObject("jsonPayload").getJSONObject("error")
        assertEquals("The app froze", entry.getString("message"))
        assertEquals("Hang", entry.labels().getString("errorType"))
        assertEquals(false, entry.labels().has("errorCategory"))
        assertTrue(error.getString("stack").startsWith("Hang: freeze\n\tat "))
        assertTrue("waitForAnAnswerThatNeverComes" in error.getString("stack"))
    }

    @Test
    fun aCrashInNativeCodeArrivesOnceAtTheNextStart() {
        val entry = dieAndStartAgain(NativeCrashingApp::class.java, ":segfaults", ApplicationExitInfo.REASON_CRASH_NATIVE)
        val error = entry.getJSONObject("jsonPayload").getJSONObject("error")
        assertEquals("The app crashed", entry.getString("message"))
        assertEquals("crash", entry.labels().getString("errorCategory"))
        if (didAndroidHandOverTheStackOf(":segfaults")) {
            assertEquals("SIGSEGV", entry.labels().getString("errorType"))
            assertTrue(error.getString("stack").startsWith("SIGSEGV: crash\n    at "))
            assertTrue("libc.so " in error.getString("nativeStack"))
        } else {
            assertEquals("Only Android 12 gives up after a second", Build.VERSION_CODES.S, Build.VERSION.SDK_INT)
            assertEquals("Crash: crash", error.getString("stack"))
        }
    }

    private fun didAndroidHandOverTheStackOf(process: String): Boolean =
        endsOf(context.packageName + process)
            .first { it.reason == ApplicationExitInfo.REASON_CRASH_NATIVE }
            .traceInputStream?.use { it.read() != -1 } == true

    private fun JSONObject.labels() = getJSONObject("labels")

    private fun dieAndStartAgain(app: Class<out VictimApp>, process: String, reason: Int): JSONObject {
        val processName = context.packageName + process
        val entries = folderOfEntries(context, processName)
        listOf(entries, folderOfRunRecords(context, processName), folderOfWaitingEntries(context, processName))
            .forEach { it.deleteRecursively() }
        val diedBefore = endsOf(processName).map { it.timestamp }.toSet()

        send(app, DIE)
        val end = waitFor("$processName to die", seconds = 120) {
            endsOf(processName).firstOrNull { it.timestamp !in diedBefore }
        }
        assertEquals("How Android saw it end", reason, end.reason)

        send(app, REPORT)
        val entry = waitFor("the report", seconds = 120) { entriesIn(processName).firstOrNull() }
        Log.i("fsl-crash-test", entry.toString())
        send(app, QUIT)
        waitFor("$processName to quit", seconds = 120) {
            endsOf(processName).firstOrNull { it.timestamp > end.timestamp }
        }
        send(app, REPORT)
        Thread.sleep(3_000)
        assertEquals("It arrives once", 1, entriesIn(processName).size)

        assertEquals("ERROR", entry.getString("severity"))
        assertEquals("true", entry.labels().getString("sentLate"))
        assertEquals("1.0.0", entry.labels().getString("releaseId"))
        assertEquals("user-1", entry.labels().getString("userId"))
        assertEquals("main-street", entry.labels().getString("store"))
        assertEquals("Checkout", entry.labels().getString("screen"))
        assertEquals("/order/42", entry.labels().getString("path"))
        val trail = entry.getJSONObject("jsonPayload").getJSONArray("breadcrumbs")
        assertEquals(
            listOf("Checkout", "tap_pay"),
            (0 until trail.length()).map { trail.getJSONObject(it).getString("name") },
        )
        assertTrue(entry.has("timestamp"))
        assertEquals("1.0.0", String(Base64.decode(entry.getJSONObject("attachments").getString("release.txt"), Base64.DEFAULT)))
        return entry
    }

    private fun send(app: Class<out VictimApp>, action: String) {
        context.sendBroadcast(Intent(context, app).setAction(action).addFlags(Intent.FLAG_RECEIVER_FOREGROUND))
    }

    private fun endsOf(processName: String): List<ApplicationExitInfo> =
        activities.getHistoricalProcessExitReasons(null, 0, 0).filter { it.processName == processName }

    private fun entriesIn(processName: String): List<JSONObject> =
        folderOfEntries(context, processName).listFiles { file -> file.extension == "json" }
            .orEmpty().map { JSONObject(it.readText()) }

    private fun <T : Any> waitFor(what: String, seconds: Int, look: () -> T?): T {
        repeat(seconds * 4) {
            look()?.let { return it }
            Thread.sleep(250)
        }
        throw AssertionError("Waited $seconds s for $what")
    }
}
