package com.dasasian.fsl

import com.dasasian.fsl.LogPayload.Breadcrumb
import java.util.UUID
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Everything one run of an app holds. `FSL` calls the shared one; a test replaces it, to set the
 * clock and to say what the system would have said, and a new one is what a restart leaves.
 *
 * Every change is made under one lock, so the calls keep their order, and the app's own code is
 * never run under it.
 */
internal class FSLClient(
    private val clock: Clock = SystemClocks,
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val runsTimers: Boolean = true,
) {
    private class Settings(
        val appId: String,
        val releaseId: String,
        val minSeverity: LogSeverity,
        val maxAttachmentBytes: Int,
        val logFunction: suspend (LogPayload) -> Unit,
    )

    private val lock = Any()
    private val scope = CoroutineScope(
        SupervisorJob() + dispatcher + CoroutineExceptionHandler { _, failure ->
            Diagnostics.error("fsl failed: ${ErrorDescribing.errorType(failure)}")
        },
    )

    private var platform: Platform? = null
    private var settings: Settings? = null
    private var consent: Consent? = null
    private var userId: String? = null
    private var userLabels: Map<String, String?> = emptyMap()
    private val appLabels = LinkedHashMap<String, String>()
    private val trail = Trail()
    private val places = Places()
    private var traceLimits: Map<String, TraceLimits> = emptyMap()
    private val judgedRuns = mutableListOf<Trace>()
    private var traceChecker: Job? = null
    private var limiter: RateLimiter? = null
    private var waiting: WaitingEntries? = null
    private val firstAttemptsQueued = mutableSetOf<String>()
    private var isPassQueued = false
    private val reportedFailures = mutableSetOf<String>()
    private var isOnline: Boolean? = null
    private var isInBackground: Boolean? = null
    private var consentRefusals = 0
    private var resets = 0
    private var newestSend: Job? = null
    private val startedAtMillis = clock.nowMillis()
    private var areCrashReportsOn = false
    private var filesForCrashReports: ((LogPayload) -> Map<String, ByteArray>)? = null
    private var runs: RunRecords? = null
    private var deliveringCrashReports: Job? = null
    private val reportsAwaitingFiles = LinkedHashMap<String, Entry>()
    private var askingForFilesSince: Duration? = null
    private val filesThread = singleThread("fsl-crash-files")
    private var handlerBefore: Thread.UncaughtExceptionHandler? = null
    private var crashHandler: Thread.UncaughtExceptionHandler? = null

    @Volatile
    private var recorded: RunRecord? = null

    private val recordsTheTrail: Boolean get() = consent != Consent.NOT_GRANTED

    fun configure(
        platform: Platform,
        appId: String,
        releaseId: String,
        consent: Consent,
        minSeverity: LogSeverity?,
        rateLimitOptions: RateLimitConfig,
        maxAttachmentBytes: Int,
        logFunction: suspend (LogPayload) -> Unit,
    ) {
        if (rateLimitOptions.reservedForErrors > rateLimitOptions.burstLimit / 2) {
            Diagnostics.warning("reservedForErrors above half of burstLimit counts as half, so warnings always have room")
        }
        val isFirst = changing {
            val isFirst = this.platform == null
            if (!isFirst) {
                userId = null
                userLabels = emptyMap()
                appLabels.clear()
            }
            val device = this.platform ?: platform.also { this.platform = it }
            val floorOfThisBuild = if (device.isDebuggable) LogSeverity.DEBUG else LogSeverity.WARNING
            settings = Settings(appId, releaseId, minSeverity ?: floorOfThisBuild, maxAttachmentBytes, logFunction)
            limiter?.let { it.config = rateLimitOptions }
                ?: run { limiter = RateLimiter(rateLimitOptions, clock.nowMillis()) }
            val entries = waiting ?: WaitingEntries(device.waitingFolder).also { waiting = it }
            entries.load(clock.nowMillis())
            entries.makeEveryEntryDue()
            if (runs == null) runs = RunRecords(device.runsFolder)
            apply(consent)
            sendWhatWaits()
            deliverCrashReports()
            isFirst
        }
        if (isFirst) {
            platform.startSignals(this)
            if (runsTimers) scope.launch {
                while (true) {
                    delay(60.seconds)
                    minutePassed()
                }
            }
        }
    }

    fun setConsent(consent: Consent) = changing { apply(consent) }

    fun setLabels(labels: Map<String, String?>): Unit = changing {
        for ((name, value) in labels) {
            if (value == null) appLabels.remove(name) else appLabels[name] = value
        }
    }

    fun setUser(userId: String, labels: Map<String, String?>): Unit = changing {
        this.userId = userId
        userLabels = labels.toMap()
    }

    fun clearUser(): Unit = changing {
        userId = null
        userLabels = emptyMap()
        settleScreen()
        trail.clear()
    }

    fun addAction(name: String) = addStep(Breadcrumb.Kind.ACTION, name)

    fun addState(name: String) = addStep(Breadcrumb.Kind.STATE, name)

    fun addHandledError(error: Throwable) = addStep(Breadcrumb.Kind.ERROR, ErrorDescribing.errorType(error))

    private fun addStep(type: Breadcrumb.Kind, name: String) = changing { addToTrail(type, name) }

    private fun addToTrail(type: Breadcrumb.Kind, name: String) {
        settleScreen()
        if (recordsTheTrail) trail.add(type, name, clock.nowMillis())
    }

    fun navigatedTo(screen: String, route: String? = null, ids: List<String> = emptyList()): Unit = changing {
        settleScreen()
        val named = NamedScreen.of(screen, route, ids)
        if (places.nameByCallAsAlreadyStepped(named)) addScreenStep(named, clock.nowMillis())
    }

    fun screenAppeared(
        id: Any,
        screen: NamedScreen,
        enclosing: List<Any> = emptyList(),
        coversTheOthers: Boolean = false,
        window: Any? = null,
        isOfRouter: Boolean = false,
        owner: Any? = null,
    ) = changePlaces {
        places.showScreen(id, screen, enclosing, coversTheOthers, clock.nowMillis(), window, isOfRouter, owner)
    }

    fun routerScreenAwaited(id: Any) = changePlaces { places.awaitRouterScreen(id) }

    fun routerScreenNoLongerAwaited(id: Any) = changePlaces { places.stopAwaitingRouterScreen(id) }

    fun screenChanged(id: Any, screen: NamedScreen, coversTheOthers: Boolean = false) =
        changePlaces { places.changeScreen(id, screen, coversTheOthers, clock.nowMillis()) }

    fun screenDisappeared(id: Any) = changePlaces { places.hideScreen(id, clock.nowMillis()) }

    fun viewAppeared(id: Any, name: String, enclosing: List<Any> = emptyList(), window: Any? = null) =
        changePlaces { places.showView(id, name, enclosing, window) }

    fun viewChanged(id: Any, name: String) = changePlaces { places.changeView(id, name) }

    fun viewDisappeared(id: Any) = changePlaces { places.hideView(id) }

    fun markIsLeaving(id: Any) = changePlaces { places.keepUntilShownAgain(id) }

    val hasLeavingMarks: Boolean get() = synchronized(lock) { places.hasLeavingMarks }

    fun forgetLeavingMarks() = changePlaces { places.forgetLeavingMarks(clock.nowMillis()) }

    fun windowCovered(window: Any) = changePlaces { places.coverWindow(window, clock.nowMillis()) }

    fun windowShownAgain(window: Any) = changePlaces { places.showWindowAgain(window, clock.nowMillis()) }

    fun windowGone(window: Any): Unit = changing { places.forgetWindow(window) }

    fun currentPlaceLabels(): Map<String, String?> = synchronized(lock) { places.labels }

    /**
     * The step of a new screen waits for the turn of the main thread to end, so that screens that
     * change places in one update leave one step. A call to the logger settles it at once.
     */
    private fun changePlaces(change: () -> Unit) {
        val device = changing {
            change()
            platform
        }
        val settle = {
            changing {
                places.forgetScreensThatLeftTheirRouter(clock.nowMillis())
                settleScreen()
            }
        }
        device?.runLaterOnMain(settle)
    }

    private fun settleScreen() {
        val (screen, changedAt) = places.takeNewScreenInFront() ?: return
        addScreenStep(screen, changedAt)
    }

    private fun addScreenStep(screen: NamedScreen, atMillis: Long) {
        if (recordsTheTrail) trail.add(Breadcrumb.Kind.NAV, screen.name, atMillis, screen.stepData)
    }

    fun configureTraces(limits: Map<String, TraceLimits>) = synchronized(lock) { traceLimits = limits.toMap() }

    fun startTrace(name: String): Trace = synchronized(lock) {
        val limits = traceLimits[name]
        val randomTail = (1..6).joinToString("") { (0 until 36).random().toString(36) }
        val run = Trace(name, clock.nowMillis().toString(36) + randomTail, limits, this, clock::elapsed)
        if (limits != null && isInBackground != true) {
            judgedRuns += run
            if (runsTimers && traceChecker == null) {
                traceChecker = scope.launch {
                    while (checkTraces()) delay(1.seconds)
                }
            }
        }
        run
    }

    fun takeFromJudgedRuns(run: Trace): Boolean = synchronized(lock) { judgedRuns.remove(run) }

    /** Reports the runs that are over a limit now. Returns whether any run is left to look at. */
    fun checkTraces(): Boolean {
        val slow: List<Pair<Trace, Trace.Slow>>
        val areRunsLeft: Boolean
        synchronized(lock) {
            slow = judgedRuns.mapNotNull { run -> run.slowNow()?.let { run to it } }
            judgedRuns.removeAll(slow.map { it.first })
            areRunsLeft = judgedRuns.isNotEmpty()
            if (!areRunsLeft) traceChecker = null
        }
        for ((run, report) in slow) run.write(report)
        return areRunsLeft
    }

    fun error(
        message: String,
        error: Throwable?,
        labels: Map<String, String?>,
        context: Map<String, Any?>,
        attachments: Map<String, ByteArray>,
        framesOfTheCall: List<StackTraceElement>,
    ) {
        val payload = error?.let(ErrorDescribing::payload) ?: ErrorDescribing.payloadOfTheCall(message, framesOfTheCall)
        val withErrorType = mapOf<String, String?>("errorType" to payload.name) + labels
        write(message, LogSeverity.ERROR, withErrorType, context, attachments, payload)
    }

    fun sendFeedback(text: String, labels: Map<String, String?>, attachments: Map<String, ByteArray>) {
        val marked = mapOf<String, String?>("feedback" to "true") + labels
        write(text, LogSeverity.NOTICE, marked, emptyMap(), attachments, isFeedback = true)
    }

    fun write(
        message: String,
        severity: LogSeverity,
        callLabels: Map<String, String?>,
        context: Map<String, Any?>,
        attachments: Map<String, ByteArray>,
        error: LogPayload.ErrorPayload? = null,
        isFeedback: Boolean = false,
    ) {
        val contextValues = plainContext(context)
        val files = attachments.mapValues { it.value.copyOf() }
        changing {
            val settings = settings ?: return Diagnostics.error("A log entry is dropped: FSL.configure has not been called")
            if (!isFeedback && (severity > settings.minSeverity || consent == Consent.NOT_GRANTED)) return
            val writtenAt = clock.nowMillis()
            settleScreen()

            val labels = withoutMissingValues(standingLabels(settings) + callLabels).toMutableMap()
            val trailBeforeThisEntry = trail.read(writtenAt)
            val actions = trail.namesOfActionsSinceTheLastScreen(RateLimiter.ACTIONS_IN_SIGNATURE, writtenAt)
            val screenInFront = places.screenInFront?.name
            if (error != null && recordsTheTrail) trail.addError(labels["errorType"] ?: "Error", writtenAt)

            if (!isFeedback) {
                val signature = error?.let {
                    RateLimiter.Signature(
                        it.name, message, screenInFront, actions, labels["releaseId"].orEmpty(), labels["userId"],
                    )
                }
                val place = RateLimiter.Place(labels["screen"], labels["route"], labels["path"], appLabels.toMap())
                when (val decision = limiter?.allow(severity, signature, place, writtenAt)) {
                    is RateLimiter.Decision.Send -> decision.repeatKey?.let { labels["repeatKey"] = it }
                    RateLimiter.Decision.CountedAsRepeat ->
                        return Diagnostics.debug("A repeated error is counted for the next summary")
                    RateLimiter.Decision.BudgetSpent ->
                        return Diagnostics.warning("A log entry is dropped: the limit is reached")
                    RateLimiter.Decision.KeptForErrors ->
                        return Diagnostics.warning("A log entry is dropped: only errors can use what is left of the limit")
                    null -> return
                }
            }

            labels["clientEntryId"] = UUID.randomUUID().toString()
            val carriesTheTrail = !isFeedback || consent == Consent.GRANTED
            val payload = attached(
                LogPayload(
                    message = message,
                    severity = severity,
                    labels = labels,
                    breadcrumbs = if (carriesTheTrail) trailBeforeThisEntry else null,
                    context = contextValues,
                    error = error,
                ),
                files,
                settings.maxAttachmentBytes,
            )
            saveAndSend(Entry(payload, writtenAt, isFeedback, consentRefusals, resets))
        }
    }

    private fun plainContext(context: Map<String, Any?>): Map<String, Any?> = runCatching {
        context.entries.associate { it.key to Json.plain(it.value) }
    }.getOrElse {
        Diagnostics.error("The context of a log entry could not be read and is left out")
        emptyMap()
    }

    fun connectionStartsAs(isOnline: Boolean) = synchronized(lock) { this.isOnline = isOnline }

    fun connectionChanged(isOnline: Boolean): Unit = changing {
        if (this.isOnline == isOnline) return
        this.isOnline = isOnline
        addToTrail(Breadcrumb.Kind.STATE, if (isOnline) "connection_back" else "connection_lost")
        if (!isOnline) return
        waiting?.makeEveryEntryDue()
        sendWhatWaits()
    }

    fun memoryRanShort(): Unit = changing {
        settleScreen()
        if (recordsTheTrail) trail.addStateUnlessNewest("memory_warning", clock.nowMillis())
    }

    fun appStartsInFront() = synchronized(lock) { isInBackground = false }

    fun enteredBackground() {
        visibilityChanged(isInBackground = true)
        sendSummaries(everything = true)
        synchronized(lock) { sendWhatWaits() }
    }

    fun enteredForeground() = visibilityChanged(isInBackground = false)

    fun minutePassed() {
        if (synchronized(lock) { isInBackground == true }) return
        sendSummaries(everything = false)
        synchronized(lock) { sendWhatWaits() }
    }

    private fun visibilityChanged(isInBackground: Boolean): Unit = changing {
        judgedRuns.clear()
        if (this.isInBackground == isInBackground) return
        this.isInBackground = isInBackground
        addToTrail(Breadcrumb.Kind.STATE, if (isInBackground) "app_background" else "app_foreground")
    }

    /** Returns once every send already started has reached the log function or failed. */
    suspend fun settled() {
        synchronized(lock) { deliveringCrashReports }?.join()
        var waitedFor: Job? = null
        while (true) {
            val newest = synchronized(lock) { newestSend }
            if (newest == null || newest === waitedFor) return
            newest.join()
            waitedFor = newest
        }
    }

    fun resetSession(): Unit = changing {
        trail.clear()
        places.forgetEveryScreenAndView()
        limiter = limiter?.let { RateLimiter(it.config, clock.nowMillis()) }
        waiting?.clear()
        forgetReportsAwaitingFiles()
        runs?.deleteEveryRecordAndCrash()
        recorded = null
        resets += 1
    }

    /** Ends this run, as the death of its process does: nothing it still has to do is done. */
    fun close() {
        scope.cancel()
        filesThread.shutdown()
        if (crashHandler != null && Thread.getDefaultUncaughtExceptionHandler() === crashHandler) {
            Thread.setDefaultUncaughtExceptionHandler(handlerBefore)
        }
        waiting?.attachments?.waitUntilDone()
    }

    val waitingEntryCount: Int get() = synchronized(lock) { waiting?.count ?: 0 }

    private fun apply(consent: Consent) {
        this.consent = consent
        waiting?.dropped?.isCounting = consent != Consent.NOT_GRANTED
        when (consent) {
            Consent.PENDING -> {}
            Consent.GRANTED -> sendWhatWaits()
            Consent.NOT_GRANTED -> {
                settleScreen()
                trail.clear()
                waiting?.keepOnlyFeedbackAndWithoutItsTrail(clock.nowMillis())
                limiter?.forgetRepeatCounts()
                consentRefusals += 1
                waiting?.dropped?.forget()
                forgetReportsAwaitingFiles()
                runs?.deleteEveryRecordAndCrash()
                recorded = null
            }
        }
    }

    private fun sendSummaries(everything: Boolean): Unit = synchronized(lock) {
        val settings = settings ?: return
        val writtenAt = clock.nowMillis()
        for (summary in limiter?.summariesDue(everything, writtenAt).orEmpty()) {
            if (LogSeverity.WARNING > settings.minSeverity) continue
            saveAndSend(Entry(payloadOf(summary, settings), writtenAt, false, consentRefusals, resets))
        }
    }

    private fun standingLabels(settings: Settings): Map<String, String?> = buildMap {
        put("appId", settings.appId)
        put("releaseId", settings.releaseId)
        put("userId", userId)
        putAll(places.labels)
        putAll(platform?.deviceLabels.orEmpty())
        putAll(appLabels)
        putAll(userLabels)
    }

    private fun withoutMissingValues(labels: Map<String, String?>): Map<String, String> = buildMap {
        for ((name, value) in labels) if (value != null) put(name, value)
    }

    private fun payloadOf(summary: RateLimiter.Summary, settings: Settings): LogPayload {
        val signature = summary.signature
        val isItsUserStillSignedIn = signature.userId != null && signature.userId == userId
        val firstSeen = iso8601Of(summary.firstSeenMillis)
        val lastSeen = iso8601Of(summary.lastSeenMillis)
        val labels = buildMap<String, String?> {
            put("appId", settings.appId)
            putAll(platform?.deviceLabels.orEmpty())
            putAll(summary.place.appLabels)
            if (isItsUserStillSignedIn) putAll(userLabels)
            put("releaseId", signature.releaseId)
            put("userId", signature.userId)
            put("screen", summary.place.screen)
            put("route", summary.place.route)
            put("path", summary.place.path)
            put("view", null)
            put("errorType", signature.errorType)
            put("repeatOf", summary.repeatOf)
            put("repeatCount", summary.repeatCount.toString())
            put("firstSeen", firstSeen)
            put("lastSeen", lastSeen)
            put("clientEntryId", UUID.randomUUID().toString())
        }
        return LogPayload(
            message = "Repeated ${summary.repeatCount} more times: ${signature.message}",
            severity = LogSeverity.WARNING,
            labels = withoutMissingValues(labels),
            context = mapOf(
                "repeat" to mapOf("count" to summary.repeatCount.toLong(), "firstSeen" to firstSeen, "lastSeen" to lastSeen),
            ),
            timestamp = lastSeen,
        )
    }

    private fun attached(payload: LogPayload, files: Map<String, ByteArray>, limit: Int): LogPayload {
        val fitting = LinkedHashMap<String, ByteArray>()
        val tooLarge = mutableListOf<String>()
        var bytesLeft = limit
        for ((name, data) in files) {
            if (data.size <= bytesLeft) {
                fitting[name] = data
                bytesLeft -= data.size
            } else {
                tooLarge += name
            }
        }
        if (tooLarge.isNotEmpty()) Diagnostics.warning("Attachments larger than maxAttachmentBytes are left out of a log entry")
        return payload.copy(attachments = fitting).namingAsFailed(tooLarge)
    }

    private fun saveAndSend(entry: Entry) {
        val entries = waiting ?: return
        val waitsForConsent = !entry.isFeedback && consent == Consent.PENDING
        if (!waitsForConsent) entries.sendStarts(entry.id)
        entries.add(entry, clock.nowMillis())
        if (!waitsForConsent) queueTheFirstSend(entry)
    }

    private fun queueTheFirstSend(entry: Entry) {
        firstAttemptsQueued += entry.id
        queue { sendForTheFirstTime(entry) }
    }

    private fun sendWhatWaits() {
        releaseReportsWhoseFilesAreOverdue()
        val entries = waiting ?: return
        if (settings == null || isPassQueued || entries.ids.all { it in firstAttemptsQueued }) return
        isPassQueued = true
        queue { sendWaitingOneAtATime() }
    }

    fun enableCrashReports(attachments: ((LogPayload) -> Map<String, ByteArray>)?): Unit = changing {
        filesForCrashReports = attachments
        if (!areCrashReportsOn) {
            areCrashReportsOn = true
            setTheCrashHandler()
            deliverCrashReports()
        }
    }

    private fun setTheCrashHandler() {
        val before = Thread.getDefaultUncaughtExceptionHandler()
        val handler = Thread.UncaughtExceptionHandler { thread, error ->
            try {
                saveUncaught(error)
            } catch (failure: Throwable) {
                runCatching { Diagnostics.error("An uncaught error could not be saved") }
            } finally {
                before?.uncaughtException(thread, error)
            }
        }
        handlerBefore = before
        crashHandler = handler
        Thread.setDefaultUncaughtExceptionHandler(handler)
    }

    private fun saveUncaught(error: Throwable) {
        val run = recorded ?: return
        val records = runs ?: return
        val now = clock.nowMillis()
        val described = ErrorDescribing.payload(asTheAppThrewIt(error))
        val labels = run.labels + mapOf(
            "errorType" to described.name,
            "errorCategory" to "crash",
            "sentLate" to "true",
            "clientEntryId" to UUID.randomUUID().toString(),
        )
        val payload = LogPayload(
            message = CRASH_MESSAGE,
            severity = LogSeverity.ERROR,
            labels = labels,
            breadcrumbs = run.trail.filter { Trail.isStillKept(it, now) },
            error = LogPayload.ErrorPayload(
                described.message, withShortenedBlocks(described.stack), described.name, described.cause,
            ),
            timestamp = iso8601Of(now),
        )
        records.saveCrash(payload, now, run.isAskingTheAppForFiles)
    }

    private fun deliverCrashReports() {
        if (!areCrashReportsOn || settings == null || deliveringCrashReports != null) return
        val device = platform ?: return
        val records = runs ?: return
        deliveringCrashReports = scope.launch {
            val read = records.delivered()
            val exits = device.pastExits().filter { it.fingerprint !in read }.map { it to stackOf(it) }
            val saved = records.crashesOfEarlierRuns()
            val reports = saved.map { crash -> crash.payload.timestamp.orEmpty() to { deliver(records, crash) } } +
                exits.map { (exit, stack) -> iso8601Of(exit.atMillis) to { deliver(records, exit, stack) } }
            for ((_, deliver) in reports.sortedBy { it.first }) changing { deliver() }
        }
    }

    private fun deliver(records: RunRecords, crash: SavedCrash) {
        if (consent == Consent.NOT_GRANTED) return
        deliverReport(crash.payload, crash.didItsRunAskForFiles)
        records.deleteCrash(crash)
    }

    private fun deliver(records: RunRecords, exit: ProcessExit, stack: CrashStack) {
        val run = records.recordOfTheRun(exit.processId, exit.atMillis, startedAtMillis)
        if (run != null && consent != Consent.NOT_GRANTED) {
            deliverReport(payloadOf(exit, stack, run), run.isAskingTheAppForFiles)
        }
        records.rememberDelivered(exit.fingerprint)
    }

    private class CrashStack(val errorType: String, val stack: String, val nativeStack: String? = null)

    private fun stackOf(exit: ProcessExit): CrashStack {
        val trace = exit.trace()
        return when (exit.kind) {
            ProcessExit.Kind.FREEZE -> {
                val frames = trace?.let { mainThreadFrames(it.decodeToString(), exit.processId) }.orEmpty()
                CrashStack("Hang", "Hang: freeze" + frames.joinToString("") { "\n\t$it" })
            }
            ProcessExit.Kind.NATIVE_CRASH -> {
                val crash = trace?.let(Tombstone::read) ?: NativeCrash("", emptyList())
                CrashStack(crash.errorType, crash.stack, crash.nativeStack)
            }
        }
    }

    private fun payloadOf(exit: ProcessExit, stack: CrashStack, run: RunRecord): LogPayload {
        val isFreeze = exit.kind == ProcessExit.Kind.FREEZE
        val labels = buildMap {
            putAll(run.labels)
            put("errorType", stack.errorType)
            if (!isFreeze) put("errorCategory", "crash")
            put("sentLate", "true")
            put("clientEntryId", UUID.randomUUID().toString())
        }
        return LogPayload(
            message = if (isFreeze) "The app froze" else CRASH_MESSAGE,
            severity = LogSeverity.ERROR,
            labels = labels,
            breadcrumbs = run.trail,
            error = LogPayload.ErrorPayload(
                message = if (isFreeze) "freeze" else "crash",
                stack = stack.stack,
                name = stack.errorType,
                nativeStack = stack.nativeStack,
            ),
            timestamp = iso8601Of(exit.atMillis),
        )
    }

    private fun deliverReport(payload: LogPayload, didItsRunAskForFiles: Boolean) {
        if (settings == null) return
        val entry = Entry(payload, clock.nowMillis(), false, consentRefusals, resets)
        val files = filesForCrashReports
        if (files == null || didItsRunAskForFiles || isAskingForFilesOverdue()) return saveAndSend(entry)
        firstAttemptsQueued += entry.id
        reportsAwaitingFiles[entry.id] = entry
        waiting?.add(entry, clock.nowMillis())
        filesThread.execute { askForFiles(entry.id, files) }
    }

    private fun askForFiles(id: String, files: (LogPayload) -> Map<String, ByteArray>) {
        val report = changing {
            val entry = reportsAwaitingFiles[id] ?: return@changing null
            askingForFilesSince = clock.elapsed()
            entry.payload
        } ?: return
        val attachments = try {
            files(report).mapValues { it.value.copyOf() }
        } catch (failure: Throwable) {
            Diagnostics.error("The files of a crash report could not be read: ${ErrorDescribing.errorType(failure)}")
            emptyMap()
        }
        changing {
            askingForFilesSince = null
            releaseReport(id, attachments)
        }
    }

    private fun releaseReport(id: String, attachments: Map<String, ByteArray>) {
        val held = reportsAwaitingFiles.remove(id) ?: return
        val settings = settings ?: return
        val entries = waiting ?: return
        firstAttemptsQueued -= id
        if (!entries.contains(id)) return
        val waitsForConsent = consent == Consent.PENDING
        if (!waitsForConsent) entries.sendStarts(id)
        var entry = held
        if (attachments.isNotEmpty()) {
            val payload = attached(held.payload, attachments, settings.maxAttachmentBytes)
            entry = Entry(payload, held.writtenAtMillis, false, held.consentRefusalsBefore, held.resetsBefore)
            entries.addAttachments(entry, clock.nowMillis())
        }
        if (!waitsForConsent) queueTheFirstSend(entry)
    }

    private fun isAskingForFilesOverdue(): Boolean =
        askingForFilesSince?.let { clock.elapsed() - it >= LONGEST_A_REPORT_IS_HELD } == true

    private fun releaseReportsWhoseFilesAreOverdue() {
        if (reportsAwaitingFiles.isEmpty() || !isAskingForFilesOverdue()) return
        Diagnostics.warning("The function for the files of a crash report has not returned in a minute; reports go without them")
        for (id in reportsAwaitingFiles.keys.toList()) releaseReport(id, emptyMap())
    }

    private fun forgetReportsAwaitingFiles() {
        firstAttemptsQueued -= reportsAwaitingFiles.keys
        reportsAwaitingFiles.clear()
    }

    private inline fun <T> changing(change: () -> T): T = synchronized(lock) {
        try {
            change()
        } finally {
            keepRecord()
        }
    }

    private fun keepRecord() {
        if (!areCrashReportsOn || !recordsTheTrail) return
        val settings = settings ?: return
        val device = platform ?: return
        val records = runs ?: return
        val now = clock.nowMillis()
        val pending = places.newScreenNotYetTaken()
        var steps = trail.read(now)
        if (pending != null) {
            val (screen, changedAt) = pending
            steps = (steps + Breadcrumb(changedAt, Breadcrumb.Kind.NAV, screen.name, screen.stepData))
                .takeLast(Trail.STEPS_KEPT)
        }
        val record = RunRecord(
            device.processId, startedAtMillis, withoutMissingValues(standingLabels(settings)), steps,
            askingForFilesSince != null,
        )
        if (recorded?.holdsTheSameAs(record) == true) return
        recorded = record
        records.write(record)
    }

    private fun queue(send: suspend () -> Unit) {
        val previous = newestSend
        newestSend = scope.launch {
            previous?.join()
            send()
        }
    }

    private suspend fun sendForTheFirstTime(entry: Entry) {
        try {
            var payload = entry.payload
            var logFunction: (suspend (LogPayload) -> Unit)? = null
            synchronized(lock) {
                val settings = settings
                if (settings != null && entry.resetsBefore == resets) {
                    val wasRefusedSince = entry.consentRefusalsBefore != consentRefusals
                    if (entry.isFeedback) {
                        if (wasRefusedSince || consent != Consent.GRANTED) payload = payload.copy(breadcrumbs = null)
                        logFunction = settings.logFunction
                    } else if (!wasRefusedSince && consent != Consent.PENDING) {
                        logFunction = settings.logFunction
                    }
                }
                if (logFunction == null) waiting?.sendNotMade(entry.id)
            }
            val send = logFunction ?: return
            if (attempt(payload, entry.id, send) == null) reportDroppedEntries()
        } finally {
            synchronized(lock) { firstAttemptsQueued -= entry.id }
        }
    }

    private suspend fun sendWaitingOneAtATime() {
        val (entries, ids) = synchronized(lock) {
            isPassQueued = false
            val entries = waiting ?: return
            entries.keepWithinLimits(clock.nowMillis())
            entries to entries.ids.filter { it !in firstAttemptsQueued }
        }
        for (id in ids) {
            val file = synchronized(lock) {
                if (entries.isDue(id, clock.nowMillis())) entries.attachmentsFile(id) to true else null to false
            }
            if (!file.second) continue
            val attachmentsOnDisk = file.first?.let(entries.attachments::read).orEmpty()
            var payload: LogPayload? = null
            var logFunction: (suspend (LogPayload) -> Unit)? = null
            synchronized(lock) {
                val settings = settings ?: return@synchronized
                val found = entries.read(id) ?: return@synchronized
                if (!found.isFeedback && consent != Consent.GRANTED) return@synchronized
                val stored = found.entry.payload
                val files = found.attachmentsInMemory ?: attachmentsOnDisk
                payload = stored
                    .copy(breadcrumbs = if (consent == Consent.GRANTED) stored.breadcrumbs else null, attachments = files)
                    .namingAsFailed(found.entry.attachmentNames.filter { it !in files })
                    .markedSentLate(found.writtenAtMillis)
                logFunction = settings.logFunction
                entries.sendStarts(id)
            }
            val ready = payload ?: continue
            val send = logFunction ?: continue
            val failure = attempt(ready, id, send)
            if (failure == null) {
                reportDroppedEntries()
                continue
            }
            if (failure.isRefusal) continue
            synchronized(lock) { entries.moveToBack(id) }
            return
        }
    }

    /**
     * Sends one waiting entry, a second time without its attachments if it is too large with them,
     * and returns what failed.
     */
    private suspend fun attempt(payload: LogPayload, id: String, logFunction: suspend (LogPayload) -> Unit): SendFailure? {
        val startedAt = clock.nowMillis()
        var failure = send(payload, id, logFunction)
        if (failure?.tooLarge == true && payload.attachments.isNotEmpty()) {
            val without = payload.namingAsFailed(payload.attachments.keys).copy(attachments = emptyMap())
            synchronized(lock) { waiting?.leaveOutAttachments(id, without.labels.getValue("attachmentsFailed")) }
            failure = send(without, id, logFunction)
        }
        synchronized(lock) { waiting?.sendEnded(id, failure, startedAt) }
        return failure
    }

    private suspend fun send(payload: LogPayload, id: String, logFunction: suspend (LogPayload) -> Unit): SendFailure? {
        try {
            logFunction(payload)
            return null
        } catch (thrown: Throwable) {
            currentCoroutineContext().ensureActive()
            val failure = SendFailure.of(thrown)
            if (synchronized(lock) { reportedFailures.add(id) }) {
                Diagnostics.error("A log entry could not be sent: ${failure.answer}")
            }
            return failure
        }
    }

    private suspend fun reportDroppedEntries() {
        val payload: LogPayload
        val counts: DroppedCounts
        val logFunction: suspend (LogPayload) -> Unit
        synchronized(lock) {
            val settings = settings ?: return
            val dropped = waiting?.dropped ?: return
            if (LogSeverity.WARNING > settings.minSeverity) return dropped.forget()
            if (consent != Consent.GRANTED) return
            val report = dropped.report ?: return
            settleScreen()
            val labels = withoutMissingValues(standingLabels(settings)) + ("clientEntryId" to UUID.randomUUID().toString())
            val total = report.counts.total
            payload = LogPayload(
                message = "fsl dropped $total ${if (total == 1L) "entry" else "entries"}",
                severity = LogSeverity.WARNING,
                labels = labels,
                dropped = report,
            )
            counts = report.counts
            logFunction = settings.logFunction
        }
        val failure = send(payload, payload.labels.getValue("clientEntryId"), logFunction)
        if (failure == null || failure.isRefusal) synchronized(lock) { waiting?.dropped?.subtract(counts) }
    }

    companion object {
        private const val CRASH_MESSAGE = "The app crashed"
        private val LONGEST_A_REPORT_IS_HELD = 60.seconds

        @Volatile
        var shared = FSLClient()
    }
}
