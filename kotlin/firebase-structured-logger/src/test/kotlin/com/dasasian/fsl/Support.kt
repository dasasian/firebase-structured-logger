package com.dasasian.fsl

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Before

internal class TestClock : Clock {
    @Volatile private var seconds = 0.0

    @Volatile private var dateChange = 0.0

    override fun nowMillis(): Long = SESSION_START_MILLIS + Math.round((seconds + dateChange) * 1000)

    override fun elapsed(): Duration = Math.round(seconds * 1000).milliseconds

    fun set(value: Double) {
        seconds = value
    }

    fun advance(value: Double) {
        seconds += value
    }

    fun changeThePhonesDate(by: Double) {
        dateChange += by
    }

    companion object {
        const val SESSION_START_MILLIS = 1_893_456_000_000L
    }
}

class Unreachable : Exception("unreachable")

class Outbox {
    val delivered = CopyOnWriteArrayList<LogPayload>()
    val refused = CopyOnWriteArrayList<LogPayload>()

    /** The entries this threw `FSL.EntryRefused` for. */
    val refusedForGood: MutableSet<String> = java.util.Collections.synchronizedSet(mutableSetOf())
    val failures = java.util.concurrent.ConcurrentHashMap<String, Throwable>()

    @Volatile var works = true

    /** `entry` refuses every entry, `files` each one with attachments, as too large. */
    @Volatile var refusal: String? = null

    @Volatile private var gate: CompletableDeferred<Unit>? = null

    @Volatile var started = 0
        private set

    val messages: List<String> get() = delivered.map { it.message }

    fun hold() {
        gate = CompletableDeferred()
    }

    fun release() {
        gate?.complete(Unit)
        gate = null
    }

    fun waitUntilStarted(count: Int) = runBlocking { withTimeout(5000) { while (started < count) kotlinx.coroutines.delay(1) } }

    val logFunction: suspend (LogPayload) -> Unit = { payload ->
        synchronized(this) { started += 1 }
        gate?.await()
        val isTooLarge = refusal == "files" && payload.attachments.isNotEmpty()
        val failure = failures[payload.message]
        if (refusal == "entry" || isTooLarge) {
            refused += payload
            refusedForGood += payload.labels["clientEntryId"].orEmpty()
            throw FSL.EntryRefused(if (isTooLarge) "413" else "400", tooLarge = isTooLarge)
        }
        if (failure != null) {
            refused += payload
            throw failure
        }
        if (!works) {
            refused += payload
            throw Unreachable()
        }
        delivered += payload
    }
}

internal class TestPlatform(
    folder: File,
    override val isDebuggable: Boolean = false,
    override val waitingFolder: Folder = DiskFolder(folder),
    override val runsFolder: Folder = DiskFolder(runsFolderBesideThe(folder)),
    override val processId: Int = 100,
    private val exits: List<ProcessExit> = emptyList(),
) : Platform {
    override fun pastExits(): List<ProcessExit> = exits

    override val deviceLabels = mapOf("platform" to "android", "deviceModel" to "Test phone", "osVersion" to "12")
    var signalsStarted = 0
    val postedToMain = mutableListOf<() -> Unit>()

    override fun startSignals(client: FSLClient) {
        signalsStarted += 1
    }

    override fun runLaterOnMain(work: () -> Unit) {
        postedToMain += work
    }

    fun runMain() {
        val posted = postedToMain.toList()
        postedToMain.clear()
        posted.forEach { it() }
    }
}

fun runsFolderBesideThe(folder: File): File = File(folder.parentFile, "${folder.name}-runs")

fun temporaryFolder(): File = Files.createTempDirectory("fsl-tests").toFile()

val LogPayload.trail: List<String> get() = breadcrumbs.orEmpty().map { "${it.type.wireName}:${it.name}" }

abstract class FSLTestCase {
    internal val clock = TestClock()
    val outbox = Outbox()
    lateinit var folder: File
    internal lateinit var platform: TestPlatform
    internal lateinit var client: FSLClient

    @Before
    fun startTheFirstClient() {
        folder = temporaryFolder()
        startNewClient()
    }

    @After
    fun endTheLastClient() {
        outbox.release()
        runBlocking { client.settled() }
        client.close()
        folder.setWritable(true)
        folder.deleteRecursively()
        runsFolderBesideThe(folder).deleteRecursively()
    }

    internal fun startNewClient(
        isDebuggable: Boolean = false,
        waitingFolder: Folder? = null,
        runsFolder: Folder? = null,
        processId: Int = 100,
        exits: List<ProcessExit> = emptyList(),
    ): FSLClient {
        client = FSLClient(clock, runsTimers = false)
        FSLClient.shared = client
        platform = TestPlatform(
            folder, isDebuggable, waitingFolder ?: DiskFolder(folder), runsFolder ?: DiskFolder(runsFolderBesideThe(folder)), processId, exits,
        )
        return client
    }

    internal fun restart(isDebuggable: Boolean = false): FSLClient {
        runBlocking { client.settled() }
        client.close()
        return startNewClient(isDebuggable)
    }

    fun configure(
        consent: Consent = Consent.GRANTED,
        minSeverity: LogSeverity? = null,
        limits: RateLimitConfig = RateLimitConfig(),
        maxAttachmentBytes: Int = 7_000_000,
        releaseId: String = "1.0.0",
    ) {
        client.configure(
            platform, "example-app", releaseId, consent, minSeverity, limits, maxAttachmentBytes, outbox.logFunction,
        )
    }

    fun sent(): List<LogPayload> {
        runBlocking { withTimeout(10_000) { client.settled() } }
        return outbox.delivered.toList()
    }

    fun files(): List<String> {
        client.close()
        return folder.list().orEmpty().sorted()
    }
}
