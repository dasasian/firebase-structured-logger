package com.dasasian.fsl

import java.io.File
import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class BreakableFolder(private val folder: Folder) : Folder by folder {
    @Volatile var isFull = false

    override fun write(name: String, bytes: ByteArray) {
        if (isFull) throw IOException("No space left")
        folder.write(name, bytes)
    }
}

class WaitingTest : FSLTestCase() {
    private fun waitingFiles(): List<File> = folder.listFiles().orEmpty().filter { it.name.endsWith(".entry") }

    private fun passAfterAReconnect() {
        client.connectionChanged(isOnline = false)
        client.connectionChanged(isOnline = true)
    }

    @Test
    fun anEntryIsOnDiskBeforeItsCallReturnsAndGoneWhenItsSendSucceeded() {
        configure()
        outbox.hold()
        FSL.warning("on disk")
        assertEquals(1, waitingFiles().size)
        outbox.release()
        sent()
        assertEquals(0, waitingFiles().size)
    }

    @Test
    fun atMostFiftyEntriesWaitAndTheOldestGoes() {
        configure(limits = RateLimitConfig(burstLimit = 200))
        outbox.works = false
        for (number in 1..55) {
            clock.advance(0.001)
            FSL.sendFeedback("feedback $number")
        }
        sent()
        assertEquals(50, client.waitingEntryCount)
        outbox.works = true
        passAfterAReconnect()
        val delivered = sent().filter { it.labels["feedback"] == "true" }
        assertEquals("feedback 6", delivered.first().message)
        assertEquals(50, delivered.size)
    }

    @Test
    fun waitingEntriesHoldAtMostFiftyMegabytes() {
        configure()
        outbox.works = false
        for (number in 1..8) {
            clock.advance(0.001)
            FSL.sendFeedback("feedback $number", attachments = mapOf("video" to ByteArray(6_900_000)))
        }
        sent()
        assertEquals(7, client.waitingEntryCount)
    }

    @Test
    fun anEntryThatWaitedSevenDaysIsDeleted() {
        configure()
        outbox.works = false
        FSL.warning("old")
        sent()
        restart()
        clock.advance(7 * 24 * 3600.0)
        configure()
        assertEquals(0, sent().size)
        assertEquals(0, client.waitingEntryCount)
        outbox.works = true
        FSL.warning("new")
        assertEquals(listOf("new", "fsl dropped 1 entry"), sent().map { it.message })
    }

    @Test
    fun aRestartSendsWhatIsOnTheDiskWithItsAttachments() {
        configure()
        outbox.works = false
        FSL.sendFeedback("it broke", attachments = mapOf("b.txt" to "two".encodeToByteArray(), "a.txt" to "one".encodeToByteArray()))
        sent()
        restart()
        outbox.works = true
        configure()
        val entry = sent().single()
        assertEquals(listOf("b.txt", "a.txt"), entry.attachments.keys.toList())
        assertEquals("one", entry.attachments.getValue("a.txt").decodeToString())
        assertEquals("true", entry.labels["sentLate"])
        assertTrue(entry.timestamp!!.endsWith("Z"))
        assertNull(entry.labels["attachmentsFailed"])
    }

    @Test
    fun anEntryWhoseAttachmentsAreDamagedIsSentAndNamesThem() {
        configure()
        outbox.works = false
        FSL.sendFeedback("it broke", attachments = mapOf("a.txt" to "one".encodeToByteArray()))
        sent()
        client.close()
        val attached = folder.listFiles().orEmpty().single { it.name.endsWith(".files") }
        attached.writeText("not what was written")
        startNewClient()
        outbox.works = true
        configure()
        assertEquals("a.txt", sent().single().labels["attachmentsFailed"])
    }

    @Test
    fun attachmentsOverTheLimitAreLeftOutInTheOrderGiven() {
        configure(maxAttachmentBytes = 10)
        FSL.warning(
            "files",
            attachments = mapOf("first" to ByteArray(6), "second" to ByteArray(6), "third" to ByteArray(4)),
        )
        val entry = sent().single()
        assertEquals(setOf("first", "third"), entry.attachments.keys)
        assertEquals("second", entry.labels["attachmentsFailed"])
    }

    @Test
    fun aPassStopsAtTheFirstThatFailsAndItGoesToTheBack() {
        configure()
        outbox.works = false
        FSL.warning("first")
        FSL.warning("second")
        sent()
        outbox.refused.clear()
        passAfterAReconnect()
        sent()
        assertEquals(listOf("first"), outbox.refused.map { it.message })
        passAfterAReconnect()
        sent()
        assertEquals(listOf("first", "second"), outbox.refused.map { it.message })
    }

    @Test
    fun aDateSetBackFreezesNothing() {
        configure()
        outbox.works = false
        FSL.warning("waits")
        sent()
        outbox.works = true
        clock.changeThePhonesDate(by = -3600.0)
        client.minutePassed()
        assertEquals(listOf("waits"), sent().map { it.message })
    }

    @Test
    fun theMinuteTimerSendsNothingInTheBackground() {
        configure()
        outbox.works = false
        FSL.warning("waits")
        sent()
        client.enteredBackground()
        sent()
        outbox.works = true
        clock.advance(3600.0)
        client.minutePassed()
        assertEquals(0, sent().size)
        client.enteredForeground()
        client.minutePassed()
        assertEquals(1, sent().size)
    }

    @Test
    fun aPassAndAFirstSendNeverSendOneEntryTwice() {
        configure()
        outbox.hold()
        FSL.warning("once")
        outbox.waitUntilStarted(1)
        passAfterAReconnect()
        client.minutePassed()
        outbox.release()
        assertEquals(listOf("once"), sent().map { it.message })
    }

    @Test
    fun damagedAndUnknownFilesAreDeletedAndLoggingGoesOn() {
        folder.resolve("7_1893456000000_damaged.entry").writeText("{")
        folder.resolve("unknown.tmp").writeText("x")
        configure()
        FSL.warning("still here")
        assertEquals(listOf("still here"), sent().map { it.message })
        assertEquals(emptyList<String>(), files())
    }

    @Test
    fun anEntryWithFieldsThisVersionDoesNotKnowIsStillSent() {
        folder.resolve("1_1893456000000_other.entry").writeText(
            """{"payload":{"message":"from another version","severity":"ERROR","labels":{"clientEntryId":"other"},
               "jsonPayload":{"something":1},"extra":true},"more":[]}""",
        )
        configure()
        assertEquals("from another version", sent().single().message)
    }

    @Test
    fun aFolderThatCannotBeWrittenKeepsNewEntriesInMemoryAndSendsAnOldOneOnce() {
        val breakable = BreakableFolder(DiskFolder(folder))
        startNewClient(waitingFolder = breakable)
        configure()
        outbox.works = false
        FSL.warning("saved")
        sent()
        breakable.isFull = true
        FSL.warning("in memory", attachments = mapOf("a" to ByteArray(3)))
        sent()
        assertEquals(2, client.waitingEntryCount)
        outbox.works = true
        passAfterAReconnect()
        assertEquals(setOf("saved", "in memory"), sent().map { it.message }.toSet())
        assertEquals(2, sent().size)
        assertEquals(setOf("a"), sent().single { it.message == "in memory" }.attachments.keys)
    }

    @Test
    fun resetSessionDeletesTheFiles() {
        configure()
        outbox.works = false
        FSL.sendFeedback("waits", attachments = mapOf("a" to ByteArray(3)))
        sent()
        client.resetSession()
        runBlocking { client.settled() }
        assertEquals(emptyList<String>(), files())
    }

    @Test
    fun oneFailingEntryWaitsLongerEachTime() {
        configure()
        outbox.works = false
        FSL.warning("fails")
        sent()
        repeat(8 * 60) {
            clock.advance(60.0)
            client.minutePassed()
            sent()
        }
        assertEquals(13, outbox.refused.size)
    }
}
