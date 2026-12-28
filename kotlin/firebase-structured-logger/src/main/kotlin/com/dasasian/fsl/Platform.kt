package com.dasasian.fsl

internal class ProcessExit(
    val processId: Int,
    val atMillis: Long,
    val kind: Kind,
    val trace: () -> ByteArray?,
) {
    enum class Kind { FREEZE, NATIVE_CRASH }

    val fingerprint: String get() = "$processId:$atMillis"
}

/** What the logger asks of the device it runs on. */
internal interface Platform {
    /** Where waiting entries are kept. It is left out of backups. */
    val waitingFolder: Folder

    val isDebuggable: Boolean

    val runsFolder: Folder

    val processId: Int

    fun pastExits(): List<ProcessExit>

    /** `platform`, `deviceModel` and `osVersion`. */
    val deviceLabels: Map<String, String>

    /**
     * Tells `client` from now on of the connection, of the app going out of sight and coming back,
     * and of memory running short. Called once.
     */
    fun startSignals(client: FSLClient)

    /** Runs `work` on the main thread, after the turn that is running. */
    fun runLaterOnMain(work: () -> Unit)
}
