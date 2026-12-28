package com.dasasian.fsl

import android.accessibilityservice.AccessibilityService
import android.app.Application
import android.content.ComponentCallbacks2
import android.content.Intent
import android.os.Build
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.dasasian.fsl.android.folderOfWaitingEntries
import java.io.File
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class AndroidGlueTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val application = context.applicationContext as Application
    private val folder: File = folderOfWaitingEntries(context)
    private val delivered = CopyOnWriteArrayList<LogPayload>()

    @Volatile private var works = true

    @Before
    fun startFromNothing() {
        folder.deleteRecursively()
        FSLClient.shared = FSLClient()
    }

    @After
    fun leaveNothing() {
        shell("cmd connectivity airplane-mode disable")
        FSLClient.shared.close()
        folder.deleteRecursively()
    }

    private fun configure(logFunction: suspend (LogPayload) -> Unit = ::receive) {
        FSL.configure(context, "example-app", "1.0.0", Consent.GRANTED, logFunction = logFunction)
    }

    private suspend fun receive(payload: LogPayload) {
        if (!works) throw IOException("down")
        delivered += payload
    }

    private fun settle() = runBlocking { withTimeout(20.seconds) { FSLClient.shared.settled() } }

    private fun trailNow(): List<String> {
        FSL.sendFeedback("trail")
        settle()
        return delivered.last().breadcrumbs.orEmpty().map { it.name }
    }

    private fun isNotOfTheConnection(step: String) = !step.startsWith("connection_")

    private fun waitForTrail(last: String, isLookedAt: (String) -> Boolean = { true }) {
        val deadline = System.currentTimeMillis() + 30_000
        while (System.currentTimeMillis() < deadline) {
            if (trailNow().lastOrNull(isLookedAt) == last) return
            Thread.sleep(200)
        }
        throw AssertionError("no step $last in ${trailNow()}")
    }

    private fun shell(command: String) {
        instrumentation.uiAutomation.executeShellCommand(command).use { output ->
            java.io.FileInputStream(output.fileDescriptor).use { it.readBytes() }
        }
    }

    @Test
    fun waitingEntriesAreInTheFolderThatIsLeftOutOfBackups() {
        configure()
        works = false
        FSL.sendFeedback("waits", attachments = mapOf("a.txt" to "one".encodeToByteArray()))
        settle()
        FSLClient.shared.close()
        assertTrue(folder.path.startsWith(context.noBackupFilesDir.path + "/"))
        assertEquals(listOf("feedback", "files"), folder.list().orEmpty().map { it.substringAfterLast('.') }.sorted())
    }

    @Test
    fun aProcessOtherThanTheMainOneHasAFolderOfItsOwn() {
        assertEquals("waiting", folderOfWaitingEntries(context, context.packageName).name)
        assertEquals("waiting-com.example_push", folderOfWaitingEntries(context, "com.example:push").name)
    }

    @Test
    fun anAppThatCanBeDebuggedSendsDebugEntriesWithTheLabelsOfThePhone() {
        configure()
        FSL.debug("a debug")
        settle()
        val labels = delivered.single().labels
        assertEquals("android", labels["platform"])
        assertEquals(Build.MODEL, labels["deviceModel"])
        assertEquals(Build.VERSION.RELEASE, labels["osVersion"])
    }

    @Test
    fun anEntryThatWaitedIsReadBackAsItWasWrittenWithAndroidsJson() {
        configure()
        works = false
        val context = mapOf("text" to "é / \"quoted\"\n", "count" to 3, "ratio" to 0.25, "none" to null, "list" to listOf(1, true))
        FSL.error("failed", IllegalStateException("cause/of"), context = context, attachments = mapOf("a.bin" to byteArrayOf(0, -1)))
        settle()
        FSLClient.shared.close()
        works = true
        FSLClient.shared = FSLClient()
        configure()
        settle()
        val entry = delivered.single()
        assertEquals("true", entry.labels["sentLate"])
        assertEquals("IllegalStateException", entry.error?.name)
        assertEquals(listOf(0.toByte(), (-1).toByte()), entry.attachments.getValue("a.bin").toList())
        val sent = JSONObject(entry.toJson()).getJSONObject("jsonPayload").getJSONObject("context")
        assertEquals("é / \"quoted\"\n", sent.getString("text"))
        assertEquals(3, sent.getInt("count"))
        assertEquals(0.25, sent.getDouble("ratio"), 0.0)
        assertTrue(sent.has("none") && sent.isNull("none"))
        assertEquals("[1,true]", sent.getJSONArray("list").toString())
    }

    @Test
    fun goingHomeAndComingBackAreStepsAndTheLaunchAndARecreationAreNot() {
        configure()
        ActivityScenario.launch(TestActivity::class.java).use { scenario ->
            scenario.recreate()
            instrumentation.waitForIdleSync()
            assertEquals(emptyList<String>(), trailNow().filter(::isNotOfTheConnection))
            assertTrue(
                "Android did not take the Home action",
                instrumentation.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME),
            )
            waitForTrail("app_background", ::isNotOfTheConnection)
            context.startActivity(
                Intent(context, TestActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            )
            waitForTrail("app_foreground", ::isNotOfTheConnection)
            assertEquals(listOf("app_background", "app_foreground"), trailNow().filter(::isNotOfTheConnection))
        }
    }

    @Test
    fun losingAndFindingTheConnectionAreSteps() {
        configure()
        Thread.sleep(2000)
        shell("cmd connectivity airplane-mode enable")
        waitForTrail("connection_lost")
        shell("cmd connectivity airplane-mode disable")
        waitForTrail("connection_back")
    }

    @Test
    fun shortMemoryIsAStepAndTheAppOutOfSightAloneIsNot() {
        configure()
        instrumentation.runOnMainSync { application.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) }
        assertEquals(emptyList<String>(), trailNow().filter(::isNotOfTheConnection))
        instrumentation.runOnMainSync { application.onLowMemory() }
        assertEquals(listOf("memory_warning"), trailNow().filter(::isNotOfTheConnection))
    }

    @Test
    fun httpsLogFunctionPostsAndKnowsItsAnswers() {
        var status = "200 OK"
        LocalServer { status }.use { server ->
            val send = FSL.httpsLogFunction(server.url, token = { "token" })
            configure()
            FSL.warning("to send")
            settle()
            val payload = delivered.single()
            runBlocking { send(payload) }
            assertEquals("Bearer token", server.received.single().headers["authorization"])
            assertEquals("to send", JSONObject(server.received.single().body).getString("message"))
            status = "401 Unauthorized"
            assertEquals(401, (runCatching { runBlocking { send(payload) } }.exceptionOrNull() as LogNotAccepted).status)
            status = "400 Bad Request"
            assertTrue(runCatching { runBlocking { send(payload) } }.exceptionOrNull() is FSL.EntryRefused)
            status = "307 Temporary Redirect\r\nLocation: ${server.url}"
            val before = server.received.size
            assertEquals(307, (runCatching { runBlocking { send(payload) } }.exceptionOrNull() as LogNotAccepted).status)
            assertEquals(before + 1, server.received.size)
        }
        LocalServer(isReading = false).use { server ->
            val large = LogPayload("large", LogSeverity.WARNING, emptyMap(), attachments = mapOf("a" to ByteArray(9_000_000)))
            val failure = runCatching { runBlocking { withTimeout(30.seconds) { postingTo(server.url, null, null, 2.seconds)(large) } } }
            assertTrue(failure.toString(), failure.exceptionOrNull() is IOException)
        }
    }
}
