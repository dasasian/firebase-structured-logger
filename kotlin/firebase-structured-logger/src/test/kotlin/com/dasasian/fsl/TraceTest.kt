package com.dasasian.fsl

import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class TraceTest : FSLTestCase() {
    private fun traced(warnAfter: Int? = null, vararg steps: Pair<String, Int>) {
        configure()
        FSL.configureTraces(
            mapOf("load" to TraceLimits(warnAfter?.seconds, steps.associate { it.first to it.second.seconds })),
        )
    }

    @Test
    fun aSlowRunIsOneWarningWithItsSteps() {
        traced(warnAfter = 3)
        val result = FSL.trace("load") { trace ->
            trace.step("fetch") { clock.advance(2.0) }
            trace.step("draw") { clock.advance(2.0) }
            42
        }
        assertEquals(42, result)
        val entry = sent().single()
        assertEquals("load slow: passed 3000 ms", entry.message)
        assertEquals("trace", entry.labels["slow"])
        assertEquals("load", entry.labels["trace"])
        val timing = entry.context["timing"] as Map<*, *>
        assertEquals(mapOf("fetch" to 2000L, "draw" to 2000L), timing["steps"])
        assertEquals(4000L, timing["elapsedMs"])
    }

    @Test
    fun aSlowStepIsNamedAndAStepStillGoingSaysSo() {
        traced(steps = arrayOf("fetch" to 1))
        val run = FSL.startTrace("load")
        run.startStep("fetch")
        clock.advance(1.0)
        client.checkTraces()
        run.end()
        val entry = sent().single()
        assertEquals("load slow: fetch passed 1000 ms, still waiting", entry.message)
        assertEquals("fetch", entry.labels["step"])
    }

    @Test
    fun aRunInTimeOrWithNoLimitsSendsNothing() {
        traced(warnAfter = 3)
        FSL.trace("load") { clock.advance(2.9) }
        FSL.trace("other") { clock.advance(100.0) }
        assertEquals(0, sent().size)
    }

    @Test
    fun aRunThatWasInTheBackgroundIsNotJudged() {
        traced(warnAfter = 3)
        FSL.trace("load") {
            client.enteredBackground()
            client.enteredForeground()
            clock.advance(10.0)
        }
        assertEquals(0, sent().size)
    }

    @Test
    fun aFailedStepIsInTheTrailAndTheErrorIsTheSameAndACancelledOneIsNot() {
        configure()
        val run = FSL.startTrace("load")
        val failure = IllegalStateException("no")
        val reached = runCatching { run.step("outer") { run.step("inner") { throw failure } } }.exceptionOrNull()
        assertSame(failure, reached)
        runCatching { run.step("cancelled") { throw CancellationException() } }
        run.startStep("halves").end(failure)
        run.end()
        run.step("after") { }
        runCatching { run.step("late") { throw failure } }
        FSL.sendFeedback("trail")
        assertEquals(listOf("state:inner failed", "state:outer failed", "state:halves failed"), sent().single().trail)
    }

    @Test
    fun aStepMaySuspendAndAStepThatReturnsFromTheCallerIsStillEnded() {
        traced(steps = arrayOf("fetch" to 1))
        fun load(run: Trace): String {
            run.step("fetch") {
                clock.advance(2.0)
                return "early"
            }
        }
        val run = FSL.startTrace("load")
        assertEquals("early", load(run))
        runBlocking {
            FSL.trace("load") { trace -> trace.step("draw") { delay(1) } }
        }
        assertEquals(listOf("load slow: fetch passed 1000 ms"), sent().map { it.message })
    }

    @Test
    fun theClientLooksOnItsOwnOnceASecond() {
        client.close()
        client = FSLClient(clock)
        configure()
        client.configureTraces(mapOf("load" to TraceLimits(1.seconds)))
        client.startTrace("load")
        clock.advance(2.0)
        outbox.waitUntilStarted(1)
        assertEquals(listOf("load slow: passed 1000 ms"), sent().map { it.message.removeSuffix(", still waiting") })
    }
}
