package com.dasasian.fsl

import com.google.firebase.functions.FirebaseFunctionsException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DroppedTest : FSLTestCase() {
    private fun report() = sent().single { it.message.startsWith("fsl dropped") }.jsonObject["jsonPayload"] as Map<*, *>

    private fun passAfterAReconnect() {
        client.connectionChanged(isOnline = false)
        client.connectionChanged(isOnline = true)
    }

    @Test
    fun aCallablesInvalidArgumentIsARefusal() {
        configure()
        outbox.failures["bad"] = FirebaseFunctionsException(FirebaseFunctionsException.Code.INVALID_ARGUMENT)
        FSL.warning("bad")
        sent()
        assertEquals(0, client.waitingEntryCount)
        FSL.warning("good")
        sent()
        assertEquals("FirebaseFunctionsException INVALID_ARGUMENT", report()["lastAnswer"])
    }

    @Test
    fun aCallablesOtherErrorsAreNone() {
        configure()
        outbox.failures["later"] = FirebaseFunctionsException(FirebaseFunctionsException.Code.INTERNAL)
        FSL.warning("later")
        sent()
        assertEquals(1, client.waitingEntryCount)
    }

    @Test
    fun theAnswerOfAnErrorIsItsClassAndNeverItsMessage() {
        configure()
        outbox.failures["secret"] = IllegalStateException("alex@example.com")
        FSL.warning("secret")
        sent()
        clock.advance(7 * 24 * 3600.0)
        FSL.warning("good")
        sent()
        passAfterAReconnect()
        assertEquals("IllegalStateException", report()["lastAnswer"])
        assertEquals(mapOf("refused" to 0L, "expired" to 1L, "noRoom" to 0L), report()["droppedEntries"])
    }

    @Test
    fun aReportThatFailsIsKeptAndOneThatIsRefusedIsNot() {
        configure()
        outbox.failures["bad"] = FSL.EntryRefused("400")
        outbox.failures["fsl dropped 1 entry"] = Unreachable()
        FSL.warning("bad")
        FSL.warning("one")
        sent()
        outbox.failures["fsl dropped 1 entry"] = FSL.EntryRefused("400")
        FSL.warning("two")
        sent()
        outbox.failures.remove("fsl dropped 1 entry")
        FSL.warning("three")
        assertEquals(listOf("one", "two", "three"), sent().map { it.message })
    }

    @Test
    fun theCountsOutliveARestartAndTheReportCarriesNoTrail() {
        configure()
        outbox.refusal = "entry"
        FSL.bc.action("tap")
        FSL.warning("refused")
        sent()
        outbox.refusal = null
        restart()
        configure()
        FSL.warning("good")
        sent()
        assertNull(sent().single { it.message == "fsl dropped 1 entry" }.breadcrumbs)
    }

    @Test
    fun aFloorAboveWarningKeepsNoCounts() {
        configure(minSeverity = LogSeverity.ERROR)
        outbox.failures["bad"] = FSL.EntryRefused("400")
        FSL.error("bad")
        FSL.error("good")
        assertEquals(listOf("good"), sent().map { it.message })
    }
}
