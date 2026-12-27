package com.dasasian.fsl

import java.util.UUID

internal class RateLimiter(config: RateLimitConfig, nowMillis: Long) {
    data class Signature(
        val errorType: String,
        val message: String,
        val screen: String?,
        val actions: List<String>,
        val releaseId: String,
        val userId: String?,
    )

    data class Place(val screen: String?, val route: String?, val path: String?, val appLabels: Map<String, String>)

    sealed interface Decision {
        class Send(val repeatKey: String?) : Decision
        data object CountedAsRepeat : Decision
        data object BudgetSpent : Decision
        data object KeptForErrors : Decision
    }

    class Summary(
        val signature: Signature,
        val repeatOf: String,
        val repeatCount: Int,
        val firstSeenMillis: Long,
        val lastSeenMillis: Long,
        val place: Place,
    )

    private class Repeats(var count: Int, val firstSeenMillis: Long, var lastSeenMillis: Long, var place: Place)

    private class Counting(var lastTouchedMillis: Long) {
        var fullCopies = 0
        val repeatKey = UUID.randomUUID().toString()
        var repeats: Repeats? = null
    }

    var config: RateLimitConfig = config
        set(value) {
            field = value
            available = minOf(available, value.burstLimit.toDouble())
        }
    private var available = config.burstLimit.toDouble()
    private var lastRefillAt = nowMillis
    private val counting = LinkedHashMap<Signature, Counting>()

    private val reserve: Double
        get() = minOf(config.reservedForErrors.toDouble(), config.burstLimit.toDouble() / 2)

    fun allow(severity: LogSeverity, signature: Signature?, place: Place, nowMillis: Long): Decision {
        refill(nowMillis)
        val counted = signature?.let { counting[it] ?: Counting(nowMillis) }
        counted?.lastTouchedMillis = nowMillis

        if (signature != null && counted != null && counted.fullCopies >= config.duplicateLimit) {
            val repeats = counted.repeats ?: Repeats(0, nowMillis, nowMillis, place)
            repeats.count += 1
            repeats.lastSeenMillis = nowMillis
            repeats.place = place
            counted.repeats = repeats
            keep(counted, signature)
            return Decision.CountedAsRepeat
        }

        if (available < 1) return Decision.BudgetSpent
        if (severity != LogSeverity.ERROR && available - 1 < reserve) return Decision.KeptForErrors
        available -= 1
        if (signature == null || counted == null) return Decision.Send(null)
        counted.fullCopies += 1
        keep(counted, signature)
        return Decision.Send(counted.repeatKey)
    }

    fun summariesDue(everything: Boolean, nowMillis: Long): List<Summary> {
        val interval = config.summaryIntervalMinutes * 60_000L
        val due = mutableListOf<Summary>()
        for ((signature, counted) in counting) {
            val repeats = counted.repeats ?: continue
            if (!everything && nowMillis - repeats.firstSeenMillis < interval) continue
            due += Summary(
                signature, counted.repeatKey, repeats.count,
                repeats.firstSeenMillis, repeats.lastSeenMillis, repeats.place,
            )
            counted.repeats = null
        }
        return due.sortedBy { it.firstSeenMillis }
    }

    fun forgetRepeatCounts() = counting.values.forEach { it.repeats = null }

    private fun refill(nowMillis: Long) {
        val elapsed = nowMillis - lastRefillAt
        if (elapsed <= 0) return
        val recharged = elapsed / 1000.0 / config.rechargeSecondsPerLog
        available = minOf(config.burstLimit.toDouble(), available + recharged)
        lastRefillAt = nowMillis
    }

    private fun keep(counted: Counting, signature: Signature) {
        counting[signature] = counted
        val overflow = counting.size - SIGNATURES_KEPT
        if (overflow <= 0) return
        counting.entries
            .filter { it.value.repeats == null }
            .sortedBy { it.value.lastTouchedMillis }
            .take(overflow)
            .map { it.key }
            .forEach { counting.remove(it) }
    }

    companion object {
        const val SIGNATURES_KEPT = 200
        const val ACTIONS_IN_SIGNATURE = 3
    }
}
