package com.dasasian.fsl

/** What the testing library asks of the logger. */
@InternalFslApi
public object TestingAccess {
    /** Returns once every send already started has reached the log function or failed. */
    public suspend fun settled() {
        FSLClient.shared.settled()
    }

    /** Empties the trail, the counts, the waiting entries, and every screen and view. */
    public fun resetSession() {
        FSLClient.shared.resetSession()
    }
}
