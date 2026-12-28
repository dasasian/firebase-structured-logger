package com.dasasian.fsl.guide.examples.firebase

import com.dasasian.fsl.LogPayload
import com.google.firebase.Firebase
import com.google.firebase.functions.functions
import kotlinx.coroutines.tasks.await

suspend fun sendToTheCallable(payload: LogPayload) {
    Firebase.functions.getHttpsCallable("logFrontendEvent").call(payload.jsonObject).await()
}
