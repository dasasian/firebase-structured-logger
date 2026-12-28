package com.dasasian.fsl.live

import android.content.Intent

/** How the receiver takes an entry: a Firebase callable's `{data}` form, or what `FSL.httpsLogFunction` posts. */
internal enum class ReceiverForm { CALLABLE, PLAIN }

/** What `typescript/smoke/androidClient.ts` gives the app, all of it in the intent that starts it. */
internal class Settings(intent: Intent) {
    private val given = intent

    val url = required("url")
    val router = Router.valueOf(required("router").uppercase())
    val form = ReceiverForm.valueOf(required("form").uppercase())
    val token: String? = intent.getStringExtra("token")
    val appId = required("appId")
    val releaseId = required("releaseId")
    val runId = required("runId")
    val errorMessage = required("errorMessage")
    val lateMessage = required("lateMessage")
    val feedbackText = required("feedbackText")
    val fileName = required("fileName")

    /** The second start of a run: the app logs nothing, and what waits from the first is sent. */
    val isRestart = intent.getBooleanExtra("isRestart", false)

    private fun required(name: String): String = requireNotNull(given.getStringExtra(name)) { "$name is not set" }
}
