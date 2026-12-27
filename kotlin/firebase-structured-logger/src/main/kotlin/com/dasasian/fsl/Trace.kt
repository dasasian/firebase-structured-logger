package com.dasasian.fsl

import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Duration

/**
 * How long a trace may take before it is reported.
 *
 * @param warnAfter The limit of a whole run.
 * @param steps The limit of each step, by its name.
 */
public class TraceLimits(
    internal val warnAfter: Duration? = null,
    internal val steps: Map<String, Duration> = emptyMap(),
)

/**
 * One run of a trace. A run sends one warning at most, the first time it is found over a limit: by
 * the look taken once a second at what is still going, or when a step or the run ends. One in time
 * sends nothing, and neither does a run during which the app was in the background. A step's name
 * is fixed in the code: it must hold no id and no person's data.
 */
public class Trace internal constructor(
    private val name: String,
    private val runId: String,
    private val limits: TraceLimits?,
    private val client: FSLClient,
    private val elapsed: () -> Duration,
) {
    internal class Slow(
        val step: String?,
        val elapsedMillis: Long,
        val limitMillis: Long,
        val finishedSteps: Map<String, Long>,
        val waiting: List<String>,
        val isStillGoing: Boolean,
    )

    private class Progress {
        val finished = LinkedHashMap<String, Long>()
        val running = LinkedHashMap<String, Duration>()
        var hasEnded = false
    }

    private val startedAt = elapsed()
    private val progress = Progress()

    /**
     * Runs `body` as the step `name`, where the caller runs; in a coroutine it may suspend. When it
     * throws, the trail gets the step `<name> failed` before the caller sees the error, which is
     * passed on unchanged. A cancelled coroutine adds nothing, and neither does a step called after
     * [end].
     */
    public inline fun <T> step(name: String, body: () -> T): T {
        val isTimed = beginStep(name)
        var failure: Throwable? = null
        try {
            return body()
        } catch (thrown: Throwable) {
            failure = thrown
            throw thrown
        } finally {
            if (isTimed) finishStep(name, failure)
        }
    }

    /**
     * Starts the step `name`, for a step that one place begins and another ends, with
     * [TraceStep.end]. It is timed as [step] times its body. A step that is never ended goes on,
     * and is reported once it is over its limit. A step started after [end] is not timed.
     */
    public fun startStep(name: String): TraceStep = TraceStep(if (beginStep(name)) this else null, name)

    /** Ends the run. A second call does nothing. */
    public fun end() {
        val moment = elapsed()
        val slow = synchronized(progress) {
            if (progress.hasEnded) return
            progress.hasEnded = true
            slowRun(moment, isStillGoing = false) ?: slowRunningStep(moment)
        }
        if (client.takeFromJudgedRuns(this) && slow != null) write(slow)
    }

    internal fun slowNow(): Slow? {
        val moment = elapsed()
        return synchronized(progress) {
            if (progress.hasEnded) null else slowRun(moment, isStillGoing = true) ?: slowRunningStep(moment)
        }
    }

    internal fun write(slow: Slow) {
        val subject = slow.step?.let { "$it " }.orEmpty()
        val stillWaiting = if (slow.isStillGoing) ", still waiting" else ""
        val labels = buildMap<String, String?> {
            put("trace", name)
            put("run", runId)
            put("slow", if (slow.step == null) "trace" else "step")
            slow.step?.let { put("step", it) }
        }
        val timing = mapOf(
            "elapsedMs" to slow.elapsedMillis,
            "limitMs" to slow.limitMillis,
            "steps" to slow.finishedSteps,
            "waiting" to slow.waiting,
        )
        client.write(
            "$name slow: ${subject}passed ${slow.limitMillis} ms$stillWaiting",
            LogSeverity.WARNING,
            labels,
            mapOf("timing" to timing),
            emptyMap(),
        )
    }

    @PublishedApi
    internal fun beginStep(step: String): Boolean {
        val moment = elapsed()
        return synchronized(progress) {
            if (!progress.hasEnded) progress.running[step] = moment
            !progress.hasEnded
        }
    }

    @PublishedApi
    internal fun finishStep(step: String, failure: Throwable?) {
        if (failure != null && failure !is CancellationException) client.addState("$step failed")
        val moment = elapsed()
        val slow = synchronized(progress) {
            if (progress.hasEnded) return
            val since = progress.running.remove(step) ?: return
            val time = moment - since
            progress.finished[step] = time.inWholeMilliseconds
            slow(step, time, limits?.steps?.get(step), isStillGoing = false)
        }
        if (slow != null && client.takeFromJudgedRuns(this)) write(slow)
    }

    internal val hasEnded: Boolean get() = synchronized(progress) { progress.hasEnded }

    private fun slowRun(moment: Duration, isStillGoing: Boolean): Slow? =
        slow(null, moment - startedAt, limits?.warnAfter, isStillGoing)

    private fun slowRunningStep(moment: Duration): Slow? = progress.running.entries.firstNotNullOfOrNull {
        slow(it.key, moment - it.value, limits?.steps?.get(it.key), isStillGoing = true)
    }

    private fun slow(step: String?, time: Duration, limit: Duration?, isStillGoing: Boolean): Slow? {
        if (limit == null || time < limit) return null
        return Slow(
            step, time.inWholeMilliseconds, limit.inWholeMilliseconds,
            progress.finished.toMap(), progress.running.keys.toList(), isStillGoing,
        )
    }
}

/** One step of a [Trace], from [Trace.startStep]. It can be ended from any thread. */
public class TraceStep internal constructor(private val trace: Trace?, private val name: String) {
    private val hasEnded = AtomicBoolean(false)

    /**
     * Ends the step. With a `failure` it is a step that failed, as when the body of [Trace.step]
     * throws it: the trail gets `<name> failed`, and nothing for a cancelled coroutine. A second
     * call does nothing, and neither does one after the trace has ended.
     */
    public fun end(failure: Throwable? = null) {
        if (hasEnded.getAndSet(true) || trace == null || trace.hasEnded) return
        trace.finishStep(name, failure)
    }
}
