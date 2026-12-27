package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LimitTest : FSLTestCase() {
    @Test
    fun afterThreeCopiesAnErrorIsCountedAndTheCountGoesAfterAnHour() {
        configure()
        repeat(5) { FSL.error("same", PaymentError("declined")) }
        clock.advance(3599.0)
        client.minutePassed()
        assertEquals(3, sent().size)
        clock.advance(1.0)
        client.minutePassed()
        val summary = sent().last()
        assertEquals("Repeated 2 more times: same", summary.message)
        assertEquals("2", summary.labels["repeatCount"])
        assertNull(summary.breadcrumbs)
        assertEquals(summary.labels["lastSeen"], summary.timestamp)
    }

    @Test
    fun theReleaseAndTheUserArePartOfWhatMakesARepeatAndASummaryHasNoOtherUsersLabels() {
        configure()
        FSL.setUser("first", mapOf("plan" to "pro"))
        repeat(4) { FSL.error("same", PaymentError("declined")) }
        FSL.setUser("second", mapOf("plan" to "free"))
        repeat(4) { FSL.error("same", PaymentError("declined")) }
        client.enteredBackground()
        val summaries = sent().filter { "repeatCount" in it.labels }
        assertEquals(listOf("first", "second"), summaries.map { it.labels["userId"] })
        assertEquals(listOf(null, "free"), summaries.map { it.labels["plan"] })
    }

    @Test
    fun moreThanHalfTheBurstKeptForErrorsCountsAsHalf() {
        configure(limits = RateLimitConfig(burstLimit = 4, reservedForErrors = 4))
        repeat(4) { FSL.warning("warning $it") }
        repeat(4) { FSL.error("error $it") }
        assertEquals(listOf("warning 0", "warning 1", "error 0", "error 1"), sent().map { it.message })
    }

    @Test
    fun noSummaryWhereTheFloorIsAboveWarning() {
        configure(minSeverity = LogSeverity.ERROR)
        repeat(5) { FSL.error("same", PaymentError("declined")) }
        client.enteredBackground()
        assertEquals(3, sent().size)
    }

    @Test
    fun onlyTheLatestTwoHundredSignaturesAreKeptAndOnesWithACountStay() {
        val limiter = RateLimiter(RateLimitConfig(burstLimit = 1000, duplicateLimit = 1), 0)
        val place = RateLimiter.Place(null, null, null, emptyMap())
        fun signature(name: String) = RateLimiter.Signature(name, "m", null, emptyList(), "1", null)
        repeat(2) { limiter.allow(LogSeverity.ERROR, signature("counted"), place, 0) }
        limiter.allow(LogSeverity.ERROR, signature("oldest"), place, 1)
        for (number in 1..200) limiter.allow(LogSeverity.ERROR, signature("$number"), place, 2L + number)
        val again = limiter.allow(LogSeverity.ERROR, signature("oldest"), place, 300)
        assertEquals(true, again is RateLimiter.Decision.Send)
        assertEquals(listOf("counted"), limiter.summariesDue(everything = true, 300).map { it.signature.errorType })
    }
}
