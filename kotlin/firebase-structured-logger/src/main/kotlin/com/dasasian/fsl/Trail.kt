package com.dasasian.fsl

import com.dasasian.fsl.LogPayload.Breadcrumb

internal class Trail {
    private val steps = ArrayDeque<Breadcrumb>()

    fun add(type: Breadcrumb.Kind, name: String, nowMillis: Long, data: Map<String, String> = emptyMap()) {
        steps.addLast(Breadcrumb(nowMillis, type, name, data))
        dropExpired(nowMillis)
        while (steps.size > STEPS_KEPT) steps.removeFirst()
    }

    fun addError(name: String, nowMillis: Long) {
        val newest = steps.lastOrNull()
        if (newest?.type == Breadcrumb.Kind.ERROR && newest.name == name) return
        add(Breadcrumb.Kind.ERROR, name, nowMillis)
    }

    fun addStateUnlessNewest(name: String, nowMillis: Long) {
        dropExpired(nowMillis)
        val newest = steps.lastOrNull()
        if (newest?.type == Breadcrumb.Kind.STATE && newest.name == name) return
        add(Breadcrumb.Kind.STATE, name, nowMillis)
    }

    fun read(nowMillis: Long): List<Breadcrumb> {
        dropExpired(nowMillis)
        return steps.toList()
    }

    fun namesOfActionsSinceTheLastScreen(count: Int, nowMillis: Long): List<String> = read(nowMillis)
        .asReversed()
        .takeWhile { it.type != Breadcrumb.Kind.NAV }
        .filter { it.type == Breadcrumb.Kind.ACTION }
        .take(count)
        .map { it.name }
        .reversed()

    fun clear() = steps.clear()

    private fun dropExpired(nowMillis: Long) {
        steps.removeAll { !isStillKept(it, nowMillis) }
    }

    companion object {
        fun isStillKept(step: Breadcrumb, nowMillis: Long): Boolean = step.timestamp > nowMillis - STEP_AGE_MILLIS

        const val STEPS_KEPT = 50
        private const val STEP_AGE_MILLIS = 5 * 60 * 1000L
    }
}
