package com.dasasian.fsl.android

private const val TRIM_MEMORY_RUNNING_LOW = 10
private const val TRIM_MEMORY_RUNNING_CRITICAL = 15
private const val TRIM_MEMORY_COMPLETE = 80

/** The levels that say memory is short. The others say only that the app went out of sight. */
internal fun isMemoryShort(trimLevel: Int): Boolean =
    trimLevel == TRIM_MEMORY_RUNNING_LOW || trimLevel == TRIM_MEMORY_RUNNING_CRITICAL || trimLevel == TRIM_MEMORY_COMPLETE

/**
 * The app is in front while one of its activities is started. The first one of a run is its
 * launch and no coming back, and one that is made anew for a new configuration never left.
 */
internal class Visibility(private val cameBack: () -> Unit, private val wentOutOfSight: () -> Unit) {
    private val started = mutableSetOf<Any>()
    private var isOutOfSight = false

    fun started(activity: Any) {
        started += activity
        if (!isOutOfSight) return
        isOutOfSight = false
        cameBack()
    }

    fun stopped(activity: Any, isChangingConfigurations: Boolean) {
        started -= activity
        if (started.isNotEmpty() || isChangingConfigurations || isOutOfSight) return
        isOutOfSight = true
        wentOutOfSight()
    }
}
