package com.dasasian.fsl

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CrashFilesTest : CrashTestCase() {
    private class Asked(
        private val files: Map<String, ByteArray> = mapOf("log.txt" to "the log of the run".encodeToByteArray()),
    ) : (LogPayload) -> Map<String, ByteArray> {
        val reports = CopyOnWriteArrayList<LogPayload>()
        val threads = CopyOnWriteArrayList<String>()
        @Volatile var holds = false
        private val released = Semaphore(0)

        override fun invoke(report: LogPayload): Map<String, ByteArray> {
            reports += report
            threads += Thread.currentThread().name
            if (holds) released.tryAcquire(20, TimeUnit.SECONDS)
            return files
        }

        fun release() {
            holds = false
            released.release(100)
        }

        fun waitUntilAsked(count: Int = 1) = runBlocking { withTimeout(5_000) { while (reports.size < count) delay(1) } }
    }

    private val held = CopyOnWriteArrayList<Asked>()

    @After
    fun releaseEveryFunction() {
        held.forEach { it.release() }
    }

    private fun aRunThatCrashed(processId: Int = 100, errors: Int = 1) {
        aRun(processId)
        FSL.setLabels(mapOf("logFile" to "run-$processId.txt"))
        repeat(errors) {
            clock.advance(1.0)
            uncaught(IllegalStateException("boom $it"))
        }
    }

    private fun sentWithFiles(count: Int = 1): List<LogPayload> {
        runBlocking { withTimeout(5_000) { while (crashes().size < count) delay(1) } }
        return crashes()
    }

    @Test
    fun theReportIsAskedForOnceWithTheLabelsOfTheRunThatCrashedOldestFirst() {
        aRunThatCrashed(errors = 2)
        val asked = Asked()
        aRun(101, attachments = asked)
        val entries = sentWithFiles(2)
        assertEquals(listOf("run-100.txt", "run-100.txt"), asked.reports.map { it.labels["logFile"] })
        assertEquals(listOf("boom 0", "boom 1"), entries.map { it.error?.message })
        assertEquals("the log of the run", entries.first().attachments["log.txt"]?.decodeToString())
        assertTrue(asked.threads.all { it == "fsl-crash-files" })
        aRun(102, attachments = asked)
        assertEquals(2, asked.reports.size)
    }

    @Test
    fun aFreezeIsAskedForToo() {
        aRun()
        val asked = Asked()
        aRun(101, exits = listOf(freeze(100)), attachments = asked)
        assertEquals(setOf("log.txt"), sentWithFiles().single().attachments.keys)
    }

    @Test
    fun theFunctionRunsOutsideTheLockAndMayCallFsl() {
        aRunThatCrashed()
        aRun(101, attachments = {
            val other = Thread { FSL.bc.action("from_another_thread") }
            other.start()
            other.join(5_000)
            FSL.warning("from the function")
            mapOf("waited" to "${other.isAlive}".encodeToByteArray())
        })
        assertEquals("false", sentWithFiles().single().attachments["waited"]?.decodeToString())
    }

    @Test
    fun theReportIsOnDiskBeforeTheFunctionRunsAndRememberedAsRead() {
        aRunThatCrashed()
        val asked = Asked().also { it.holds = true; held += it }
        aRun(101, attachments = asked)
        asked.waitUntilAsked()
        assertEquals(1, folder.list().orEmpty().count { it.endsWith(".entry") })
        assertEquals(emptyList<String>(), runFiles("crash-"))
        assertEquals(emptyList<LogPayload>(), crashes())
        asked.release()
        assertEquals(1, sentWithFiles().size)
    }

    @Test
    fun aFunctionThatThrowsCostsTheFilesAndNotTheReport() {
        aRunThatCrashed()
        aRun(101, attachments = { error("no log") })
        val entry = sentWithFiles().single()
        assertEquals(emptyMap<String, ByteArray>(), entry.attachments)
    }

    @Test
    fun aFileOverTheLimitIsNamedAndASmallerOneStillGoes() {
        aRunThatCrashed()
        val files = linkedMapOf("video" to ByteArray(20), "note" to ByteArray(5))
        aRun(101, attachments = Asked(files), maxAttachmentBytes = 10)
        val entry = sentWithFiles().single()
        assertEquals(setOf("note"), entry.attachments.keys)
        assertEquals("video", entry.labels["attachmentsFailed"])
    }

    @Test
    fun afterANoTheFunctionIsNeverAsked() {
        aRunThatCrashed()
        val asked = Asked()
        aRun(101, consent = Consent.NOT_GRANTED, attachments = asked)
        assertEquals(emptyList<LogPayload>(), crashes())
        assertEquals(emptyList<LogPayload>(), asked.reports)
    }

    @Test
    fun whileConsentIsPendingTheFilesWaitWithTheirReport() {
        aRunThatCrashed()
        val asked = Asked()
        aRun(101, consent = Consent.PENDING, attachments = asked)
        asked.waitUntilAsked()
        runBlocking { withTimeout(5_000) { while (folder.list().orEmpty().none { it.endsWith(".files") }) delay(1) } }
        assertEquals(emptyList<LogPayload>(), crashes())
        FSL.setConsent(Consent.GRANTED)
        assertEquals(setOf("log.txt"), sentWithFiles().single().attachments.keys)
    }

    @Test
    fun aNoWhileTheFunctionRunsKeepsNothing() {
        aRunThatCrashed()
        val asked = Asked().also { it.holds = true; held += it }
        aRun(101, attachments = asked)
        asked.waitUntilAsked()
        FSL.setConsent(Consent.NOT_GRANTED)
        asked.release()
        FSL.setConsent(Consent.GRANTED)
        assertEquals(emptyList<LogPayload>(), crashes())
        assertEquals(0, client.waitingEntryCount)
    }

    @Test
    fun aFunctionThatNeverReturnsHoldsItsReportAndThoseBehindItForAMinute() {
        aRunThatCrashed(errors = 2)
        val asked = Asked().also { it.holds = true; held += it }
        aRun(101, attachments = asked)
        asked.waitUntilAsked()
        clock.advance(59.0)
        client.minutePassed()
        assertEquals(emptyList<LogPayload>(), crashes())
        clock.advance(1.0)
        client.minutePassed()
        val entries = sentWithFiles(2)
        assertEquals(1, asked.reports.size)
        assertTrue(entries.all { it.attachments.isEmpty() })
    }

    @Test
    fun afterAFunctionThatDiedWithTheAppTheReportGoesWithoutFilesAndItsOwnCrashIsNotAskedAbout() {
        aRunThatCrashed()
        val asked = Asked().also { it.holds = true; held += it }
        aRun(101, attachments = asked)
        asked.waitUntilAsked()
        uncaught(IllegalStateException("in the function"))
        val again = Asked()
        startNewRunAfterADeath(102, again)
        val entries = sentWithFiles(2)
        assertEquals(setOf("boom 0", "in the function"), entries.map { it.error?.message }.toSet())
        assertTrue(entries.all { it.attachments.isEmpty() })
        assertEquals(emptyList<LogPayload>(), again.reports)
    }

    @Test
    fun theCrashOfARunWhoseFunctionReturnedIsAskedFor() {
        aRunThatCrashed()
        val asked = Asked()
        aRun(101, attachments = asked)
        sentWithFiles()
        uncaught(IllegalStateException("later"))
        val again = Asked()
        aRun(102, attachments = again)
        sentWithFiles(2)
        assertEquals(1, again.reports.size)
    }

    @Test
    fun aCrashDuringTheReadingAtTheStartIsLeftForTheNextRun() {
        val isReading = CountDownLatch(1)
        val mayGoOn = CountDownLatch(1)
        val slowToRead = ProcessExit(99, clock.nowMillis(), ProcessExit.Kind.FREEZE) {
            isReading.countDown()
            mayGoOn.await(20, TimeUnit.SECONDS)
            null
        }
        aRun(100, exits = listOf(slowToRead))
        assertTrue(isReading.await(5, TimeUnit.SECONDS))
        uncaught(IllegalStateException("at launch"))
        mayGoOn.countDown()
        sent()
        assertEquals(emptyList<LogPayload>(), crashes())
        val asked = Asked()
        aRun(101, attachments = asked)
        assertEquals(setOf("log.txt"), sentWithFiles().single().attachments.keys)
        assertEquals("at launch", asked.reports.single().error?.message)
    }

    private fun startNewRunAfterADeath(processId: Int, attachments: (LogPayload) -> Map<String, ByteArray>) {
        client.close()
        clock.advance(10.0)
        startNewClient(processId = processId)
        configure()
        FSL.enableCrashReports(attachments)
    }
}
