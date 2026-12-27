package com.dasasian.fsl

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlin.time.Duration
import kotlin.time.Duration.Companion.nanoseconds

internal interface Clock {
    fun nowMillis(): Long

    /** Time passed, on a clock that a change of the phone's date does not move. */
    fun elapsed(): Duration
}

internal object SystemClocks : Clock {
    override fun nowMillis(): Long = System.currentTimeMillis()

    override fun elapsed(): Duration = System.nanoTime().nanoseconds
}

private val iso8601 = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

internal fun iso8601Of(millis: Long): String = iso8601.format(Instant.ofEpochMilli(millis))
