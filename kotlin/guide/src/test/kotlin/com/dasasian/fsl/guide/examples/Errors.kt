package com.dasasian.fsl.guide.examples.errors

import com.dasasian.fsl.FSL
import kotlin.coroutines.cancellation.CancellationException

suspend fun refreshOrders(fetch: suspend () -> Unit) {
    try {
        fetch()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        FSL.error("refreshing the orders failed", failure, context = mapOf("attempt" to 1))
    }
}

fun cacheWasStale(ageInSeconds: Int) {
    FSL.warning("the order cache was stale", context = mapOf("ageInSeconds" to ageInSeconds))
    FSL.info("reading the orders from the server")
    FSL.debug("the cache was dropped")
}
