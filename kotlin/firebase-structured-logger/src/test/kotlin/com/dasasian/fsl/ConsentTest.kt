package com.dasasian.fsl

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ConsentTest : FSLTestCase() {
    @Test
    fun pendingKeepsEntriesAndSendsFeedbackWithoutTheTrail() {
        configure(Consent.PENDING)
        FSL.bc.action("tap")
        FSL.warning("kept")
        FSL.sendFeedback("it broke")
        assertEquals(listOf("it broke"), sent().map { it.message })
        assertNull(sent().single().breadcrumbs)
        assertEquals(1, client.waitingEntryCount)
    }

    @Test
    fun aYesSendsWhatWaitedAsSentLateAndALaterFeedbackHasTheTrail() {
        configure(Consent.PENDING)
        FSL.bc.action("tap")
        FSL.warning("first")
        FSL.warning("second")
        FSL.setConsent(Consent.GRANTED)
        FSL.sendFeedback("it broke")
        assertEquals(listOf("first", "second", "it broke"), sent().map { it.message })
        assertEquals("true", sent()[0].labels["sentLate"])
        assertEquals(listOf("action:tap"), sent()[2].trail)
    }

    @Test
    fun aNoRecordsNothingAndSendsOnlyFeedback() {
        configure(Consent.NOT_GRANTED)
        FSL.bc.action("tap")
        FSL.error("an error")
        FSL.sendFeedback("it broke")
        assertEquals(listOf("it broke"), sent().map { it.message })
        assertNull(sent().single().breadcrumbs)
    }

    @Test
    fun aNoDeletesWhatWaitsAndTakesTheTrailFromWaitingFeedback() {
        configure()
        outbox.works = false
        FSL.bc.action("tap")
        FSL.warning("a warning")
        FSL.sendFeedback("it broke")
        sent()
        FSL.setConsent(Consent.NOT_GRANTED)
        assertEquals(1, client.waitingEntryCount)
        outbox.works = true
        client.connectionChanged(isOnline = false)
        client.connectionChanged(isOnline = true)
        assertEquals(listOf("it broke"), sent().map { it.message })
        assertNull(sent().single().breadcrumbs)
    }

    @Test
    fun aNoDoesNotCallBackASendThatStartedAndDropsTheNext() {
        configure()
        outbox.hold()
        FSL.warning("under way")
        FSL.warning("queued")
        outbox.waitUntilStarted(1)
        FSL.setConsent(Consent.NOT_GRANTED)
        outbox.release()
        assertEquals(listOf("under way"), sent().map { it.message })
        assertEquals(0, client.waitingEntryCount)
    }

    @Test
    fun whilePendingEntriesStayOnDiskOverARestart() {
        configure(Consent.PENDING)
        FSL.warning("kept")
        restart()
        configure(Consent.PENDING)
        assertEquals(0, sent().size)
        restart()
        configure(Consent.GRANTED)
        assertEquals(listOf("kept"), sent().map { it.message })
    }

    @Test
    fun aNoDeletesTheCountsOfRepeatsAndOfDroppedEntries() {
        configure()
        repeat(5) { FSL.error("same", PaymentError("declined")) }
        sent()
        outbox.refusal = "entry"
        FSL.warning("refused")
        sent()
        outbox.refusal = null
        FSL.setConsent(Consent.NOT_GRANTED)
        FSL.setConsent(Consent.GRANTED)
        runBlocking { client.settled() }
        client.enteredBackground()
        FSL.warning("next")
        assertEquals(listOf("same", "same", "same", "next"), sent().map { it.message })
    }
}
