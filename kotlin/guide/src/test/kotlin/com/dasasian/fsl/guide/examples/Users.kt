package com.dasasian.fsl.guide.examples.users

import com.dasasian.fsl.FSL

fun storeWasChosen(storeId: String) {
    FSL.setLabels(mapOf("storeId" to storeId))
}

fun userChanged(userId: String?) {
    if (userId != null) {
        FSL.setUser(userId, labels = mapOf("plan" to "team"))
    } else {
        FSL.clearUser()
    }
}

fun checkoutFailed(basketId: String, failure: Exception) {
    FSL.error("checkout failed", failure, labels = mapOf("basketId" to basketId))
}
