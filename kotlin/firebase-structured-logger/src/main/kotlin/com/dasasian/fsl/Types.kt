package com.dasasian.fsl

/**
 * Whether the person agreed to the app collecting data. The app decides how and when to ask.
 * Feedback is sent in every case, because the person wrote it and pressed Send.
 */
public enum class Consent {
    /** Not asked yet. The trail is kept and entries wait on the phone. Feedback goes without the trail. */
    PENDING,

    /** The trail is recorded and entries are sent, with those that waited. */
    GRANTED,

    /**
     * No trail is recorded and the one there is emptied. Entries are not sent, and those that
     * waited are deleted, with the counts of repeats. Feedback goes without the trail.
     */
    NOT_GRANTED,
}

/** How serious an entry is. The names are Cloud Logging's. The most serious comes first. */
public enum class LogSeverity {
    ERROR,
    WARNING,

    /** What `FSL.sendFeedback` sends. */
    NOTICE,
    INFO,
    DEBUG,
}

/**
 * How many entries may go out, and when repeats of one error are only counted. The budget and the
 * counts are of one run of the app. Feedback is under none of these limits.
 *
 * @param burstLimit How many entries can go at once.
 * @param rechargeSecondsPerLog After a burst, how many seconds before one more can go.
 * @param reservedForErrors How many of `burstLimit` only errors may use. More than half of
 *   `burstLimit` counts as half.
 * @param duplicateLimit How many full copies of one error go before it is only counted.
 * @param summaryIntervalMinutes How long after the first counted repeat the count is sent. It is
 *   also sent when the app goes to the background.
 */
public class RateLimitConfig(
    internal val burstLimit: Int = 50,
    internal val rechargeSecondsPerLog: Int = 60,
    internal val reservedForErrors: Int = 10,
    internal val duplicateLimit: Int = 3,
    internal val summaryIntervalMinutes: Int = 60,
)

/**
 * For fsl's own testing library. An app has no use for what this marks, and it can change in any
 * version.
 */
@RequiresOptIn(level = RequiresOptIn.Level.ERROR, message = "For fsl's testing library only")
@Retention(AnnotationRetention.BINARY)
@Target(AnnotationTarget.CLASS)
public annotation class InternalFslApi
