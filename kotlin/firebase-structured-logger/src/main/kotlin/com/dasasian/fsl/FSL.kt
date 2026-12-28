package com.dasasian.fsl

import android.content.Context
import com.dasasian.fsl.android.AndroidPlatform
import kotlin.time.Duration.Companion.seconds

/**
 * fsl's client for an Android app. Every call works from any thread, returns at once and keeps its
 * order: an entry is on disk, with its trail and labels, before the call returns, and only the send
 * is later. It is removed when its send has succeeded, so one that could not be sent goes later,
 * after a restart too. A call before [configure] never fails the app: a step is kept, an entry is
 * dropped.
 *
 * The guide for coding agents, for each capability what it gives, when it fits, how to add it and
 * the mistakes to avoid, is `CAPABILITIES.md` at the top of this library's AAR, of the same version
 * as the library: `unzip -p <the AAR> CAPABILITIES.md`. Gradle keeps a downloaded AAR under
 * `~/.gradle/caches/modules-2/files-2.1/com.dasasian/firebase-structured-logger/`.
 */
public object FSL {
    /**
     * Sets fsl up, once, in the app's `Application`. A second call replaces the first: the trail,
     * the counts and the waiting entries stay, and the user and the app's labels must be set again.
     * A process of the app's other than its main one keeps waiting entries of its own.
     *
     * @param context Any context of the app.
     * @param appId The app's name in the logs.
     * @param releaseId The build the entries come from.
     * @param consent Whether the person agreed. There is no default, on purpose; see [Consent].
     * @param minSeverity Entries less severe than this are not sent; feedback always is. By default
     *   `DEBUG` in an app that can be debugged and `WARNING` in any other.
     * @param rateLimitOptions How many entries may go, and when repeats are only counted.
     * @param maxAttachmentBytes The most one entry's attachments may hold together, taken in the
     *   order given. One that does not fit is left out and named in the label `attachmentsFailed`;
     *   the entry is sent.
     * @param logFunction Sends one entry; [httpsLogFunction] is a ready one for a log receiver at an
     *   address. The send failed when it throws. With [EntryRefused] the entry is dropped; with any
     *   other error it is tried again, after 1, 2, 4, 8, 16 and 32 minutes and then each hour, and
     *   at once after `configure` and when the connection comes back, for 7 days. At most 50 entries
     *   and 50 MB wait. An entry can arrive twice, with the same `clientEntryId`. It is called off
     *   the main thread, one entry at a time.
     */
    public fun configure(
        context: Context,
        appId: String,
        releaseId: String,
        consent: Consent,
        minSeverity: LogSeverity? = null,
        rateLimitOptions: RateLimitConfig = RateLimitConfig(),
        maxAttachmentBytes: Int = 7_000_000,
        logFunction: suspend (LogPayload) -> Unit,
    ) {
        FSLClient.shared.configure(
            AndroidPlatform(context.applicationContext), appId, releaseId, consent, minSeverity,
            rateLimitOptions, maxAttachmentBytes, logFunction,
        )
    }

    /**
     * A ready `logFunction` for a log receiver at an address: it posts the entry as JSON to `url`.
     *
     * An answer 400 throws [EntryRefused], and the entry is dropped. 413 throws it with `tooLarge`,
     * and the entry goes once more without its attachments. It throws another error, so the entry
     * waits and is sent again, for any other answer outside 200 to 299, for a redirect, when the
     * server cannot be reached or nothing has moved for a minute, and when `token` or `headers`
     * throws.
     *
     * @param token The sign-in token, sent as `Authorization: Bearer <token>`. Asked for each send,
     *   because a token expires. With no token, or an empty one, no `Authorization` header is sent.
     * @param headers More headers, such as App Check's `X-Firebase-AppCheck`. Asked for each send.
     *   One given here replaces fsl's own of the same name, whatever its case.
     */
    public fun httpsLogFunction(
        url: String,
        token: (suspend () -> String?)? = null,
        headers: (suspend () -> Map<String, String>)? = null,
    ): suspend (LogPayload) -> Unit = postingTo(url, token, headers, idleAllowed = 60.seconds)

    /**
     * Throw this from a `logFunction` of your own when the server will never take the entry. The
     * entry is then dropped at once and counted in the report of dropped entries. With `tooLarge`
     * it is first sent once more without its attachments.
     *
     * Throw it only for an answer that no later send can change. Offline, a server that is down
     * (5xx), an expired sign-in (401, 403) and a wrong address (404) can all pass: for those throw
     * any other error, and the entry waits.
     *
     * @param answer What the server said, as a status or a short code. It is written to the logs,
     *   cut at 100 characters, so it must hold no personal data.
     * @param tooLarge The entry is too large.
     */
    public class EntryRefused(public val answer: String, public val tooLarge: Boolean = false) :
        Exception("The entry is refused: $answer")

    /**
     * Changes the answer at any time. `GRANTED` sends what waited; `NOT_GRANTED` deletes it,
     * except feedback, which loses its trail. A send that has already started is not called back.
     */
    public fun setConsent(consent: Consent) {
        FSLClient.shared.setConsent(consent)
    }

    /**
     * Labels of the whole app, such as the store a tablet belongs to: on every entry from now on,
     * also before anyone signs in and after [clearUser]. Adds to those set before; a key with a
     * `null` value is removed. Where a [setUser] label or a label of a log call has the same name,
     * that one wins. They last as long as the run, so set them at each start; a second [configure]
     * forgets them, as it does the user. An entry has those of the moment it was written.
     */
    public fun setLabels(labels: Map<String, String?>) {
        FSLClient.shared.setLabels(labels)
    }

    /** The person signed in, with any labels to put on each of their entries. */
    public fun setUser(userId: String, labels: Map<String, String?> = emptyMap()) {
        FSLClient.shared.setUser(userId, labels)
    }

    /**
     * Forgets the person and empties the trail, so the next person's report does not carry the last
     * person's steps. Entries already written keep their user.
     */
    public fun clearUser() {
        FSLClient.shared.clearUser()
    }

    /**
     * Logs an error. `message` says what the app was doing; the error gives the label `errorType`,
     * its class (`SaveError.DiskFull`), and the stack of where it was thrown. With no `error` the
     * type is `Error` and the stack that of this call.
     *
     * A label with a `null` value means "no value": it replaces the label fsl set itself, and is
     * not sent. `context` is read as this call is made: texts, numbers, booleans, `null`, maps and
     * lists stay what they are, and anything else is sent as its `toString()`.
     */
    public fun error(
        message: String,
        error: Throwable? = null,
        labels: Map<String, String?> = emptyMap(),
        context: Map<String, Any?> = emptyMap(),
        attachments: Map<String, ByteArray> = emptyMap(),
    ) {
        val framesOfTheCall = if (error != null) {
            emptyList()
        } else {
            Throwable().stackTrace.dropWhile { it.className == FSL::class.java.name }
        }
        FSLClient.shared.error(message, error, labels, context, attachments, framesOfTheCall)
    }

    /** Logs something wrong that the app went on from. */
    public fun warning(
        message: String,
        labels: Map<String, String?> = emptyMap(),
        context: Map<String, Any?> = emptyMap(),
        attachments: Map<String, ByteArray> = emptyMap(),
    ) {
        FSLClient.shared.write(message, LogSeverity.WARNING, labels, context, attachments)
    }

    /** Sent only where the severity floor lets it through: by default in an app that can be debugged. */
    public fun info(
        message: String,
        labels: Map<String, String?> = emptyMap(),
        context: Map<String, Any?> = emptyMap(),
        attachments: Map<String, ByteArray> = emptyMap(),
    ) {
        FSLClient.shared.write(message, LogSeverity.INFO, labels, context, attachments)
    }

    /** Sent only where the severity floor lets it through: by default in an app that can be debugged. */
    public fun debug(
        message: String,
        labels: Map<String, String?> = emptyMap(),
        context: Map<String, Any?> = emptyMap(),
        attachments: Map<String, ByteArray> = emptyMap(),
    ) {
        FSLClient.shared.write(message, LogSeverity.DEBUG, labels, context, attachments)
    }

    /**
     * Sends what the person wrote. It is under no limit and no severity floor, and is sent whatever
     * the consent; it carries the trail only when consent is `GRANTED`.
     */
    public fun sendFeedback(
        text: String,
        labels: Map<String, String?> = emptyMap(),
        attachments: Map<String, ByteArray> = emptyMap(),
    ) {
        FSLClient.shared.sendFeedback(text, labels, attachments)
    }

    /**
     * The labels of where the person is now: `screen`, `route`, `path` and `view`. A feedback form
     * is a screen too, so take them when the form opens and pass them as `labels` to
     * [sendFeedback], where they replace fsl's own. One with no value is there as `null`, and so
     * replaces too.
     */
    public fun currentPlaceLabels(): Map<String, String?> = FSLClient.shared.currentPlaceLabels()

    /**
     * Sends what ends the app: an error in Kotlin or Java that nothing catches, the app not
     * responding, and a crash in native code. Each arrives at the next start, as an `ERROR` with the
     * trail, screen, labels and release of the run it ended. Call it at launch, after [configure],
     * in every run: a run that did not call it is not reported.
     *
     * For errors that nothing catches it sets the process's handler, which calls the one set before,
     * so another crash reporter keeps working. A reporter set after this call must call it in turn.
     * A freeze the app came back from, or that the person ended without "Close app", is not heard.
     *
     * @param attachments Files to send with a report, by name; `maxAttachmentBytes` holds for them as
     *   for every attachment. It gets the report as it will be sent, with the labels of the run that
     *   ended, at the next start. It is called once for each report, oldest first, one at a time and
     *   off the main thread, so it may block and call fsl; while consent is `PENDING` too, and never
     *   when it is `NOT_GRANTED`. The report is saved before the call, so a function that throws or
     *   crashes costs the files and not the report, and is not asked about that crash. A report is
     *   held for it for a minute: after that it goes without files, as do those behind it. A second
     *   call of `enableCrashReports` replaces the function for the reports that come after.
     */
    public fun enableCrashReports(attachments: ((LogPayload) -> Map<String, ByteArray>)? = null) {
        FSLClient.shared.enableCrashReports(attachments)
    }

    /**
     * The limits of each trace, by its name. Replaces every limit. Read when a run starts, so set
     * them before the first. A trace with no limits is never reported.
     */
    public fun configureTraces(limits: Map<String, TraceLimits>) {
        FSLClient.shared.configureTraces(limits)
    }

    /**
     * Runs `body` as one run of the trace `name`, ended when `body` returns or throws. The result
     * and the error are passed on unchanged; in a coroutine `body` may suspend.
     */
    public inline fun <T> trace(name: String, body: (Trace) -> T): T {
        val run = startTrace(name)
        try {
            return body(run)
        } finally {
            run.end()
        }
    }

    /**
     * One run of the trace `name`, for a flow that begins in one place and ends in another. Call
     * `end()` when it is over: a run that is not ended is reported as slow once its limit passes.
     */
    public fun startTrace(name: String): Trace = FSLClient.shared.startTrace(name)

    /**
     * Sends an error, a warning and an info entry labelled `errorType: fsl-verify`, to check a new
     * setup. The info entry goes only where the severity floor lets it through.
     */
    public fun sendTestLog() {
        val labels = mapOf("errorType" to "fsl-verify")
        error("[fsl-verify] Test error — logging pipeline check", labels = labels, context = mapOf("test" to true))
        warning("[fsl-verify] Test warning", labels = labels)
        info("[fsl-verify] Test info", labels = labels)
    }

    /**
     * Steps of the trail said from code. A name is fixed in the code: it must hold no id and no
     * person's data.
     */
    public object bc {
        /** The person did something, `refresh_menu`. */
        public fun action(name: String) {
            FSLClient.shared.addAction(name)
        }

        /** Something is now so, `cart_emptied`. */
        public fun state(name: String) {
            FSLClient.shared.addState(name)
        }

        /**
         * An error the code handled and did not log, named by its class. Not for an error the app
         * logs: that one adds its own step.
         */
        public fun handledError(error: Throwable) {
            FSLClient.shared.addHandledError(error)
        }
    }
}
