package com.dasasian.fsl

import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Before

fun recorded(name: String): ByteArray =
    CrashTestCase::class.java.getResourceAsStream("/crashes/$name")!!.use { it.readBytes() }

abstract class CrashTestCase : FSLTestCase() {
    val reachedTheHandlerBefore = CopyOnWriteArrayList<Throwable>()
    private var handlerOfTheTestRunner: Thread.UncaughtExceptionHandler? = null

    @Before
    fun setAHandlerThatWasThereBefore() {
        handlerOfTheTestRunner = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { _, error -> reachedTheHandlerBefore += error }
    }

    @After
    fun putTheTestRunnersHandlerBack() {
        Thread.setDefaultUncaughtExceptionHandler(handlerOfTheTestRunner)
    }

    fun runsFolder(): File = runsFolderBesideThe(folder)

    fun runFiles(prefix: String): List<String> = runsFolder().list().orEmpty().filter { it.startsWith(prefix) }.sorted()

    internal fun aRun(
        processId: Int = 100,
        consent: Consent = Consent.GRANTED,
        releaseId: String = "1.0.0",
        attachments: ((LogPayload) -> Map<String, ByteArray>)? = null,
        exits: List<ProcessExit> = emptyList(),
        maxAttachmentBytes: Int = 7_000_000,
        minSeverity: LogSeverity? = null,
    ): FSLClient {
        runBlocking { withTimeout(10_000) { client.settled() } }
        client.close()
        clock.advance(10.0)
        startNewClient(processId = processId, exits = exits)
        configure(consent, releaseId = releaseId, maxAttachmentBytes = maxAttachmentBytes, minSeverity = minSeverity)
        FSL.enableCrashReports(attachments)
        return client
    }

    fun uncaught(error: Throwable) {
        Thread.getDefaultUncaughtExceptionHandler()!!.uncaughtException(Thread.currentThread(), error)
    }

    fun crashes(): List<LogPayload> = sent().filter { it.message.startsWith("The app ") }

    internal fun freeze(processId: Int, atMillis: Long = clock.nowMillis(), trace: String = "anr-android17.txt") =
        ProcessExit(processId, atMillis, ProcessExit.Kind.FREEZE) { recorded(trace) }

    internal fun nativeCrash(processId: Int, atMillis: Long = clock.nowMillis(), trace: String = "tombstone-segv-android17.pb") =
        ProcessExit(processId, atMillis, ProcessExit.Kind.NATIVE_CRASH) { recorded(trace) }
}
