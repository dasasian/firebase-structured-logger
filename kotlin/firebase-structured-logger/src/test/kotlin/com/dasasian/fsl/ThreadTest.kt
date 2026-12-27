package com.dasasian.fsl

import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Test

class ThreadTest : FSLTestCase() {
    @Test
    fun manyThreadsAtOnceLoseNothingAndKeepEachThreadsOrder() {
        configure(limits = RateLimitConfig(burstLimit = 1000))
        val threads = (1..8).map { number ->
            thread {
                repeat(5) { round ->
                    FSL.bc.action("$number-$round")
                    FSL.sendFeedback("$number-$round")
                }
            }
        }
        threads.forEach { it.join() }
        val entries = sent()
        assertEquals(40, entries.size)
        for (entry in entries) assertEquals(true, "action:${entry.message}" in entry.trail)
        for (number in 1..8) {
            assertEquals(
                (0..4).map { "$number-$it" },
                entries.map { it.message }.filter { it.startsWith("$number-") },
            )
        }
    }

    @Test
    fun aLogFunctionThatLogsDoesNotDeadlock() {
        client.configure(
            platform, "example-app", "1", Consent.GRANTED, null, RateLimitConfig(), 7_000_000,
        ) { payload ->
            if (payload.message == "first") FSL.warning("from the log function")
            outbox.logFunction(payload)
        }
        FSL.warning("first")
        sent()
        assertEquals(listOf("first", "from the log function"), sent().map { it.message })
    }

    @Test
    fun aLogFunctionThatTimesOutIsAFailedSendAndTheNextGoes() {
        configure()
        outbox.failures["slow"] = runCatching {
            kotlinx.coroutines.runBlocking { kotlinx.coroutines.withTimeout(1) { kotlinx.coroutines.delay(1000) } }
        }.exceptionOrNull()!!
        FSL.warning("slow")
        FSL.warning("next")
        assertEquals(listOf("next"), sent().map { it.message })
        assertEquals(1, client.waitingEntryCount)
    }
}
