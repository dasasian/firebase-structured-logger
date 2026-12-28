package com.dasasian.fsl.guide.examples.traces

import com.dasasian.fsl.FSL
import com.dasasian.fsl.TraceLimits
import com.dasasian.fsl.TraceStep
import kotlin.time.Duration.Companion.seconds

fun setTraceLimits() {
    FSL.configureTraces(
        mapOf(
            "load_menu" to TraceLimits(warnAfter = 3.seconds, steps = mapOf("fetch" to 1.seconds)),
            "sync" to TraceLimits(steps = mapOf("upload" to 10.seconds)),
        ),
    )
}

suspend fun loadMenu(fetch: suspend () -> String): String =
    FSL.trace("load_menu") { trace ->
        trace.step("fetch") { fetch() }
    }

fun sync(upload: (onDone: (Throwable?) -> Unit) -> Unit) {
    val trace = FSL.startTrace("sync")
    val uploading: TraceStep = trace.startStep("upload")
    upload { failure ->
        uploading.end(failure)
        trace.end()
    }
}
