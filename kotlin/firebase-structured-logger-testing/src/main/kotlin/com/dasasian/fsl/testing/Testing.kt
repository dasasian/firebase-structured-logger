package com.dasasian.fsl.testing

import com.dasasian.fsl.InternalFslApi
import com.dasasian.fsl.LogPayload
import com.dasasian.fsl.TestingAccess

/**
 * What a test sees of what was sent: the real output, after the severity floor, the limits and the
 * consent.
 */
public class Capture internal constructor() {
    private val received = mutableListOf<LogPayload>()

    /** Every entry [logFunction] received, in order. */
    public val entries: List<LogPayload> get() = synchronized(received) { received.toList() }

    /** Pass this as the `logFunction` of `FSL.configure`. */
    public val logFunction: suspend (LogPayload) -> Unit = { payload -> synchronized(received) { received.add(payload) } }

    /** Empties [entries]. The logger's own state stays; [resetSession] empties that. */
    public fun clear() {
        synchronized(received) { received.clear() }
    }

    /**
     * Returns once every send already started has reached the log function or failed. A log call
     * returns before its entry is sent, so a test waits here before it reads [entries].
     */
    @OptIn(InternalFslApi::class)
    public suspend fun settled() {
        TestingAccess.settled()
    }
}

/** A new, empty capture. */
public fun captureEntries(): Capture = Capture()

/**
 * Empties the trail, the counts of repeats and of dropped entries, and the entries waiting to be
 * sent, and forgets every screen and view. A mark that is still on show is not known again until it
 * appears again. The setup, the consent and the user stay. The next connection or background change
 * adds its step, whatever an earlier test left.
 */
@OptIn(InternalFslApi::class)
public fun resetSession() {
    TestingAccess.resetSession()
}
