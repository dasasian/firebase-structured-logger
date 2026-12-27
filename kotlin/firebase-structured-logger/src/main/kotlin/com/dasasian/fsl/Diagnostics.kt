package com.dasasian.fsl

import android.util.Log

/** fsl's own words about itself, to logcat. They never hold what an entry holds. */
internal object Diagnostics {
    private const val TAG = "fsl"

    fun debug(message: String) = write(Log.DEBUG, message)

    fun warning(message: String) = write(Log.WARN, message)

    fun error(message: String) = write(Log.ERROR, message)

    private fun write(priority: Int, message: String) {
        try {
            Log.println(priority, TAG, message)
        } catch (noAndroidInAUnitTest: RuntimeException) {
            return
        }
    }
}
