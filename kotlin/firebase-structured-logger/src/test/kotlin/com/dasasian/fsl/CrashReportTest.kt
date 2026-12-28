package com.dasasian.fsl

import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class PayError {
    class DiskFull(message: String, cause: Throwable? = null) : Exception(message, cause)
}

class CrashReportTest : CrashTestCase() {
    private fun aRunThatPays(processId: Int = 100, releaseId: String = "1.0.0") {
        aRun(processId, releaseId = releaseId)
        FSL.setUser("user-1")
        FSL.setLabels(mapOf("store" to "main-street"))
        client.navigatedTo("Checkout", "/order/:id", listOf("42"))
        FSL.bc.action("tap_pay")
    }

    @Test
    fun anUncaughtErrorIsSentAtTheNextStartWithWhatItsRunHadAndItsOwnTime() {
        aRunThatPays()
        clock.advance(2.0)
        val diedAt = clock.nowMillis()
        uncaught(PayError.DiskFull("no room", IllegalStateException("under it")))
        assertEquals("Nothing is sent as the app dies", emptyList<LogPayload>(), crashes())
        clock.advance(3600.0)
        aRun(101, releaseId = "2.0.0")

        val entry = crashes().single()
        assertEquals("The app crashed", entry.message)
        assertEquals(LogSeverity.ERROR, entry.severity)
        assertEquals("PayError.DiskFull", entry.labels["errorType"])
        assertEquals("crash", entry.labels["errorCategory"])
        assertEquals("true", entry.labels["sentLate"])
        assertEquals("1.0.0", entry.labels["releaseId"])
        assertEquals("user-1", entry.labels["userId"])
        assertEquals("main-street", entry.labels["store"])
        assertEquals("Checkout", entry.labels["screen"])
        assertEquals("/order/42", entry.labels["path"])
        assertEquals(listOf("nav:Checkout", "action:tap_pay"), entry.trail)
        assertEquals(iso8601Of(diedAt), entry.timestamp)
        assertEquals("no room", entry.error?.message)
        assertEquals("IllegalStateException: under it", entry.error?.cause)
        assertTrue(entry.error!!.stack.startsWith("com.dasasian.fsl.PayError\$DiskFull: no room\n\tat "))
        assertTrue("\nCaused by: java.lang.IllegalStateException: under it" in entry.error!!.stack)
        assertNull(entry.error?.nativeStack)
    }

    @Test
    fun aCheckedExceptionThatAndroidWrappedKeepsItsOwnName() {
        aRunThatPays()
        val thrown = PayError.DiskFull("no room")
        val wrapper = RuntimeException(java.lang.reflect.InvocationTargetException(thrown))
        wrapper.stackTrace =
            arrayOf(StackTraceElement("com.android.internal.os.RuntimeInit\$MethodAndArgsCaller", "run", "RuntimeInit.java", 585))
        uncaught(wrapper)
        assertEquals("The handler before gets what Android threw", listOf<Throwable>(wrapper), reachedTheHandlerBefore)
        clock.advance(1.0)
        uncaught(RuntimeException(java.lang.reflect.InvocationTargetException(thrown)))
        aRun(101)
        assertEquals(listOf("PayError.DiskFull", "RuntimeException"), crashes().map { it.labels["errorType"] })
    }

    @Test
    fun theHandlerThatWasSetBeforeIsCalledAndOneCrashArrivesOnce() {
        aRunThatPays()
        val error = IllegalStateException("boom")
        uncaught(error)
        assertEquals(listOf<Throwable>(error), reachedTheHandlerBefore)
        aRun(101)
        assertEquals(1, crashes().size)
        aRun(102)
        assertEquals(1, outbox.delivered.count { it.message == "The app crashed" })
        assertEquals(emptyList<String>(), runFiles("crash-"))
    }

    @Test
    fun theHandlerBeforeIsCalledAlsoWhenTheErrorCannotBeSaved() {
        val full = object : Folder by DiskFolder(runsFolder()) {
            override fun write(name: String, bytes: ByteArray) = throw IOException("no room")
        }
        client.close()
        startNewClient(runsFolder = full)
        configure()
        FSL.enableCrashReports()
        uncaught(IllegalStateException("boom"))
        assertEquals(1, reachedTheHandlerBefore.size)
    }

    @Test
    fun anErrorOnAnotherThreadAndTwoAtOnceAreEachSaved() {
        aRunThatPays()
        val both = CountDownLatch(2)
        (1..2).map { number ->
            thread {
                both.countDown()
                both.await()
                uncaught(IllegalStateException("thread $number"))
            }
        }.forEach { it.join() }
        aRun(101)
        assertEquals(setOf("thread 1", "thread 2"), crashes().map { it.error?.message }.toSet())
    }

    @Test
    fun anErrorIsSavedWhileAnotherThreadHoldsTheClientsLock() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val disk = DiskFolder(folder)
        val slow = object : Folder by disk {
            override fun write(name: String, bytes: ByteArray) {
                entered.countDown()
                release.await(10, TimeUnit.SECONDS)
                disk.write(name, bytes)
            }
        }
        client.close()
        startNewClient(waitingFolder = slow)
        configure()
        FSL.enableCrashReports()
        val logging = thread { FSL.warning("slow to save") }
        assertTrue(entered.await(5, TimeUnit.SECONDS))
        val dying = thread { uncaught(IllegalStateException("boom")) }
        dying.join(5_000)
        val didNotWait = !dying.isAlive
        release.countDown()
        logging.join()
        assertTrue(didNotWait)
        assertEquals(1, runFiles("crash-").size)
    }

    @Test
    fun aStackOverflowKeepsTheNewestLinesOfEachBlock() {
        aRunThatPays()
        val error = StackOverflowError("stack size 8188KB")
        error.stackTrace = Array(1024) { StackTraceElement("a", "recurse", "r8-map-id-abc", it + 1) }
        uncaught(error)
        aRun(101)
        val lines = crashes().single().error!!.stack.lines()
        assertEquals(101, lines.size)
        assertEquals("\tat a.recurse(r8-map-id-abc:1)", lines[1])
        assertEquals("\tat a.recurse(r8-map-id-abc:100)", lines.last())
    }

    @Test
    fun anOutOfMemoryErrorIsSavedByItsName() {
        aRunThatPays()
        uncaught(OutOfMemoryError("Failed to allocate"))
        aRun(101)
        assertEquals("OutOfMemoryError", crashes().single().labels["errorType"])
    }

    @Test
    fun aCrashLoopSpendsNoBudgetAndKeepsNoMoreThanTheWaitingListHolds() {
        aRun()
        repeat(60) { uncaught(IllegalStateException("the same")) }
        assertEquals(50, runFiles("crash-").size)
        aRun(101)
        assertEquals(50, crashes().size)
        assertTrue(crashes().none { "repeatKey" in it.labels })
        uncaught(IllegalStateException("the same"))
        aRun(102)
        assertEquals(51, crashes().size)
    }

    @Test
    fun aHighSeverityFloorStillSendsACrash() {
        aRun(minSeverity = LogSeverity.ERROR)
        uncaught(IllegalStateException("boom"))
        aRun(101, minSeverity = LogSeverity.ERROR, exits = listOf(freeze(100)))
        assertEquals(2, crashes().size)
    }

    @Test
    fun whileConsentIsPendingACrashWaitsOnThePhone() {
        aRun(consent = Consent.PENDING)
        FSL.bc.action("tap_pay")
        uncaught(IllegalStateException("boom"))
        aRun(101, consent = Consent.PENDING)
        assertEquals(emptyList<LogPayload>(), crashes())
        FSL.setConsent(Consent.GRANTED)
        assertEquals(listOf("action:tap_pay"), crashes().single().trail)
    }

    @Test
    fun afterANoNothingIsRecordedOrSaved() {
        aRun(consent = Consent.NOT_GRANTED)
        FSL.bc.action("tap_pay")
        uncaught(IllegalStateException("boom"))
        assertEquals(emptyList<String>(), runFiles("run-") + runFiles("crash-"))
        assertEquals(1, reachedTheHandlerBefore.size)
    }

    @Test
    fun aNoDeletesTheRecordsAndTheSavedCrashesForGood() {
        aRunThatPays()
        uncaught(IllegalStateException("boom"))
        FSL.setConsent(Consent.NOT_GRANTED)
        assertEquals(emptyList<String>(), runFiles("run-") + runFiles("crash-"))
        aRun(101, exits = listOf(freeze(100)))
        assertEquals(emptyList<LogPayload>(), crashes())
    }

    @Test
    fun aRunThatStartsWithANoSendsNothingOfTheRunsBeforeAlsoLater() {
        aRunThatPays()
        uncaught(IllegalStateException("boom"))
        val exit = freeze(100)
        aRun(101, consent = Consent.NOT_GRANTED, exits = listOf(exit))
        aRun(102, exits = listOf(exit))
        assertEquals(emptyList<LogPayload>(), crashes())
    }

    @Test
    fun aFreezeHasTheTrailPlaceLabelsAndReleaseOfItsRunAndAndroidsTime() {
        aRunThatPays()
        clock.advance(20.0)
        val exit = freeze(100)
        aRun(101, releaseId = "2.0.0", exits = listOf(exit))

        val entry = crashes().single()
        assertEquals("The app froze", entry.message)
        assertEquals(LogSeverity.ERROR, entry.severity)
        assertEquals("Hang", entry.labels["errorType"])
        assertNull(entry.labels["errorCategory"])
        assertEquals("true", entry.labels["sentLate"])
        assertEquals("1.0.0", entry.labels["releaseId"])
        assertEquals("Checkout", entry.labels["screen"])
        assertEquals("user-1", entry.labels["userId"])
        assertEquals(listOf("nav:Checkout", "action:tap_pay"), entry.trail)
        assertEquals(iso8601Of(exit.atMillis), entry.timestamp)
        assertEquals("freeze", entry.error?.message)
        assertEquals("Hang", entry.error?.name)
        assertTrue(entry.error!!.stack.startsWith("Hang: freeze\n\tat java.lang.Thread.sleep(Native method)\n\tat "))
    }

    @Test
    fun aCrashInNativeCodeNamesItsSignalAndKeepsTheAddresses() {
        aRunThatPays()
        aRun(101, exits = listOf(nativeCrash(100)))
        val entry = crashes().single()
        assertEquals("The app crashed", entry.message)
        assertEquals("SIGSEGV", entry.labels["errorType"])
        assertEquals("crash", entry.labels["errorCategory"])
        assertEquals("crash", entry.error?.message)
        assertEquals(listOf("nav:Checkout", "action:tap_pay"), entry.trail)
        assertTrue(entry.error!!.stack.startsWith("SIGSEGV: crash\n    at "))
        assertTrue(entry.error!!.nativeStack!!.lines().all { it.endsWith(" pc") })
    }

    @Test
    fun androidsRecordsAreReadOnce() {
        aRunThatPays()
        val exit = freeze(100)
        aRun(101, exits = listOf(exit))
        aRun(102, exits = listOf(exit))
        assertEquals(1, outbox.delivered.count { it.message == "The app froze" })
    }

    @Test
    fun aProcessIdThatWasUsedAgainTakesTheRunThatHadItWhenItEnded() {
        aRunThatPays(processId = 100, releaseId = "1.0.0")
        clock.advance(1.0)
        val first = freeze(100)
        aRunThatPays(processId = 100, releaseId = "2.0.0")
        clock.advance(1.0)
        val second = nativeCrash(100)
        aRun(101, exits = listOf(second, first))
        assertEquals(
            listOf("The app froze" to "1.0.0", "The app crashed" to "2.0.0"),
            crashes().map { it.message to it.labels["releaseId"] },
        )
    }

    @Test
    fun aRecordWhoseRunLeftNothingIsNotSent() {
        aRunThatPays(processId = 100)
        clock.advance(100.0)
        client.close()
        val ofARunFslDidNotWatch = freeze(555)
        aRun(101, exits = listOf(ofARunFslDidNotWatch))
        assertEquals(emptyList<LogPayload>(), crashes())
    }

    @Test
    fun theFirstStartWithCrashReportsSendsNoneOfAndroidsOlderRecords() {
        val old = listOf(freeze(90), nativeCrash(91))
        clock.advance(100.0)
        aRun(exits = old)
        assertEquals(emptyList<LogPayload>(), crashes())
    }

    @Test
    fun severalOldRecordsEachFindTheirRunOldestFirst() {
        aRunThatPays(processId = 100)
        clock.advance(1.0)
        val first = freeze(100)
        aRunThatPays(processId = 101)
        clock.advance(1.0)
        val second = nativeCrash(101)
        aRunThatPays(processId = 102)
        uncaught(IllegalStateException("third"))
        aRun(103, exits = listOf(second, first))
        assertEquals(listOf("freeze", "crash", "third"), crashes().map { it.error?.message })
    }

    @Test
    fun aTraceThatAndroidDidNotKeepLeavesTheFirstLine() {
        aRunThatPays()
        val exits = listOf(
            ProcessExit(100, clock.nowMillis(), ProcessExit.Kind.FREEZE) { null },
            ProcessExit(100, clock.nowMillis() + 1, ProcessExit.Kind.NATIVE_CRASH) { "no tombstone".encodeToByteArray() },
        )
        aRun(101, exits = exits)
        assertEquals(listOf("Hang: freeze", "Crash: crash"), crashes().map { it.error?.stack })
    }

    @Test
    fun withoutTheCallThereIsNoHandlerNoRecordAndNothingIsRead() {
        val before = Thread.getDefaultUncaughtExceptionHandler()
        startNewClient(exits = listOf(freeze(100)))
        configure()
        FSL.bc.action("tap_pay")
        assertTrue(Thread.getDefaultUncaughtExceptionHandler() === before)
        assertEquals(emptyList<String>(), runsFolder().list().orEmpty().toList())
        assertEquals(emptyList<LogPayload>(), sent())
    }

    @Test
    fun aSecondCallSetsNoSecondHandler() {
        aRun()
        val first = Thread.getDefaultUncaughtExceptionHandler()
        FSL.enableCrashReports()
        assertTrue(Thread.getDefaultUncaughtExceptionHandler() === first)
    }

    @Test
    fun calledBeforeConfigureItRecordsOnceFslIsSetUp() {
        FSL.enableCrashReports()
        uncaught(IllegalStateException("before the setup"))
        assertEquals(emptyList<String>(), runsFolder().list().orEmpty().toList())
        configure()
        assertEquals(1, runFiles("run-").size)
        assertEquals(1, reachedTheHandlerBefore.size)
    }

    @Test
    fun theRecordIsOnDiskWhenACallReturnsAndHoldsNoLogLines() {
        aRun()
        fun record() = runsFolder().resolve(runFiles("run-").single()).readText()
        client.screenAppeared(Any(), NamedScreen("Checkout"))
        assertTrue("\"screen\":\"Checkout\"" in record())
        assertTrue("\"name\":\"Checkout\"" in record())
        FSL.bc.state("cart_emptied")
        assertTrue("cart_emptied" in record())
        FSL.warning("a line of the app")
        assertTrue("a line of the app" !in record())
        client.memoryRanShort()
        assertTrue("memory_warning" in record())
    }

    @Test
    fun aRecordIsNotWrittenAgainWhenNothingInItChanged() {
        aRun()
        FSL.bc.action("tap_pay")
        val file = runsFolder().resolve(runFiles("run-").single())
        file.setLastModified(1_000)
        FSL.setLabels(emptyMap())
        FSL.setConsent(Consent.GRANTED)
        assertEquals(1_000, file.lastModified())
        FSL.bc.action("tap_pay")
        assertNotEquals(1_000, file.lastModified())
    }

    @Test
    fun theRecordsOfTheLastFiveRunsAreKept() {
        repeat(8) { aRun(100 + it) }
        assertEquals((103..107).map { "-$it.json" }, runFiles("run-").map { it.substring(it.lastIndexOf('-')) })
    }
}
