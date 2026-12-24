import Foundation
import os

/// Everything one run of an app holds. `FSL` calls the shared one; a test replaces it, to set the
/// clock and to say what the system would have said, and a new one is what a restart leaves.
package final class FSLClient: Sendable {
    private struct Settings {
        var appId: String
        var releaseId: String
        var minSeverity: LogSeverity
        var maxAttachmentBytes: Int
        var logFunction: @Sendable (LogPayload) async throws -> Void
    }

    private struct State {
        var settings: Settings?
        var consent: Consent?
        var userId: String?
        var userLabels: FSL.Labels = [:]
        var appLabels: [FSL.LabelKey: String] = [:]
        var trail = Trail()
        var places = Places()
        var traceLimits: [String: TraceLimits] = [:]
        var judgedRuns: [Trace] = []
        var isCheckingTraces = false
        var limiter: RateLimiter?
        var waiting: WaitingEntries
        var firstAttemptsQueued: Set<String> = []
        var isPassQueued = false
        var reportedFailures: Set<String> = []
        var isOnline: Bool?
        var isInBackground: Bool?
        var consentRefusals = 0
        var resets = 0
        var newestSend: Task<Void, Never>?
        var signals: SystemSignals?
        var hangSeverity: LogSeverity?
        var filesForCrashReports: (@Sendable (LogPayload) -> [String: Data])?
        var reportsAwaitingFiles: [String: Entry] = [:]
        var askingForFilesSince: Duration?
        var listener: CrashReportListener?
        var runs: RunRecords
        var recorded: RunRecord?
        var reportsBeforeSetup: [[CrashReport]] = []

        var recordsTheTrail: Bool { consent != .notGranted }
    }

    private static let sharedSlot = OSAllocatedUnfairLock(initialState: FSLClient(observesSystem: true))

    package static var shared: FSLClient { sharedSlot.withLock { $0 } }

    package static func replaceShared(with client: FSLClient) {
        sharedSlot.withLock { $0 = client }
    }

    private let state: OSAllocatedUnfairLock<State>
    private let folder: FolderOutOfBackups
    private let now: @Sendable () -> Date
    private let startedAt: Date
    private let elapsed: @Sendable () -> Duration
    private let isPreview: Bool
    private let observesSystem: Bool
    private let run: Run
    private let startListening: @Sendable (CrashReportListener) -> Void
    private let queueThatAsksTheAppForFiles = DispatchQueue(label: "FirebaseStructuredLogger.filesOfCrashReports", qos: .utility)
    private static let longestAReportIsHeldForItsFiles = Duration.seconds(60)

    /// What tells this run of the app apart in the record of a crash.
    struct Run: Sendable {
        var processId: Int32 = ProcessInfo.processInfo.processIdentifier
        var appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        var appBuild = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        var appBinary = Bundle.main.executableURL?.lastPathComponent ?? ""
    }

    init(
        now: @escaping @Sendable () -> Date = { Date() },
        elapsed: @escaping @Sendable () -> Duration = FSLClient.timeThatTheDeviceClockCannotMove(),
        environment: [String: String] = ProcessInfo.processInfo.environment,
        observesSystem: Bool = false,
        folder: URL? = nil,
        runsFolder: URL? = nil,
        run: Run = Run(),
        startListening: (@Sendable (CrashReportListener) -> Void)? = nil
    ) {
        let waitingFolder = FolderOutOfBackups(folder ?? FolderOutOfBackups.ofWaitingEntries)
        self.folder = waitingFolder
        let besideTheFolder = folder.map { $0.deletingLastPathComponent().appending(path: "\($0.lastPathComponent)-runs", directoryHint: .isDirectory) }
        let runs = RunRecords(folder: FolderOutOfBackups(runsFolder ?? besideTheFolder ?? FolderOutOfBackups.ofRuns))
        state = OSAllocatedUnfairLock(uncheckedState: State(waiting: WaitingEntries(folder: waitingFolder), runs: runs))
        self.run = run
        self.startListening = startListening ?? { if observesSystem { $0.start() } }
        startedAt = now()
        self.now = now
        self.elapsed = elapsed
        isPreview = environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1"
        self.observesSystem = observesSystem
    }

    package static func timeThatTheDeviceClockCannotMove() -> @Sendable () -> Duration {
        let start = ContinuousClock.now
        return { start.duration(to: .now) }
    }

    func configure(
        appId: String,
        releaseId: String,
        consent: Consent,
        minSeverity: LogSeverity?,
        rateLimitOptions: RateLimitConfig,
        maxAttachmentBytes: Int,
        logFunction: @escaping @Sendable (LogPayload) async throws -> Void
    ) {
        #if DEBUG
        let floorOfThisBuild = LogSeverity.debug
        #else
        let floorOfThisBuild = LogSeverity.warning
        #endif
        if rateLimitOptions.reservedForErrors > rateLimitOptions.burstLimit / 2 {
            Diagnostics.log.warning("reservedForErrors above half of burstLimit counts as half, so warnings always have room")
        }
        changing { state in
            if state.settings != nil {
                state.userId = nil
                state.userLabels = [:]
                state.appLabels = [:]
            }
            state.settings = Settings(
                appId: appId, releaseId: releaseId, minSeverity: minSeverity ?? floorOfThisBuild,
                maxAttachmentBytes: maxAttachmentBytes, logFunction: logFunction
            )
            if state.limiter == nil {
                state.limiter = RateLimiter(config: rateLimitOptions, now: now())
            } else {
                state.limiter?.config = rateLimitOptions
            }
            if observesSystem, state.signals == nil { state.signals = SystemSignals(self) }
            if !isPreview {
                state.waiting.load(at: now())
                state.waiting.makeEveryEntryDue()
            }
            apply(consent, to: &state)
            sendWhatWaits(&state)
            deliverReportsFromBeforeSetup(&state)
        }
    }

    func setConsent(_ consent: Consent) {
        changing { apply(consent, to: &$0) }
    }

    func enableCrashReports(hangSeverity: LogSeverity, attachments: (@Sendable (LogPayload) -> [String: Data])? = nil) {
        if isPreview { return }
        let newListener: CrashReportListener? = changing { state in
            state.hangSeverity = hangSeverity
            state.filesForCrashReports = attachments
            deliverReportsFromBeforeSetup(&state)
            guard state.listener == nil else { return nil }
            let listener = CrashReportListener { [weak self] reports in self?.receive(reports) }
            state.listener = listener
            return listener
        }
        if let newListener { startListening(newListener) }
    }

    /// The crashes and freezes of one delivery. Reports that come before `configure` and
    /// `enableCrashReports` wait for them.
    func receive(_ reports: [CrashReport]) {
        if isPreview || reports.isEmpty { return }
        changing { state in
            state.reportsBeforeSetup.append(reports)
            deliverReportsFromBeforeSetup(&state)
        }
    }

    var waitingEntryCount: Int {
        state.withLockUnchecked { $0.waiting.count }
    }

    func waitForAttachments() {
        folder.waitForAttachments()
    }

    func waitForCrashFiles() {
        queueThatAsksTheAppForFiles.sync {}
    }

    func setLabels(_ labels: FSL.Labels) {
        changing { state in
            for (name, value) in labels {
                state.appLabels[name] = value
            }
        }
    }

    func setUser(_ userId: String, labels: FSL.Labels) {
        changing { state in
            state.userId = userId
            state.userLabels = labels
        }
    }

    func clearUser() {
        changing { state in
            state.userId = nil
            state.userLabels = [:]
            settleScreen(in: &state)
            state.trail.clear()
        }
    }

    package func addStep(action name: String) {
        addStep(.action, name)
    }

    func addStep(state name: String) {
        addStep(.state, name)
    }

    func addStep(handledError error: any Error) {
        addStep(.error, ErrorDescribing.errorType(of: error))
    }

    private func addStep(_ type: LogPayload.Breadcrumb.Kind, _ name: String) {
        changing { addToTrail(type, name, in: &$0) }
    }

    private func addToTrail(_ type: LogPayload.Breadcrumb.Kind, _ name: String, in state: inout State) {
        settleScreen(in: &state)
        if state.recordsTheTrail { state.trail.add(type, name, at: now()) }
    }

    package func navigatedTo(_ screen: String, route: String? = nil, ids: [String] = []) {
        changing { state in
            settleScreen(in: &state)
            let named = NamedScreen(screen, route: route, ids: ids)
            if state.places.nameByCallAsAlreadyStepped(named) { addStep(to: named, at: now(), in: &state) }
        }
    }

    package func screenAppeared(
        _ id: UUID, _ screen: String, route: String?, ids: [String], enclosing: [UUID], isOnlyPeeking: Bool = false,
        coversTheOthers: Bool = false
    ) {
        screenAppeared(
            id, NamedScreen(screen, route: route, ids: ids), enclosing: enclosing, isOnlyPeeking: isOnlyPeeking,
            coversTheOthers: coversTheOthers
        )
    }

    func screenAppeared(
        _ id: UUID, _ screen: NamedScreen, enclosing: [UUID] = [], isOnlyPeeking: Bool = false, coversTheOthers: Bool
    ) {
        changePlaces {
            $0.showScreen(id, screen, enclosing: enclosing, isOnlyPeeking: isOnlyPeeking, coversTheOthers: coversTheOthers, at: $1)
        }
    }

    package func screenChanged(_ id: UUID, _ screen: String, route: String?, ids: [String], coversTheOthers: Bool = false) {
        screenChanged(id, to: NamedScreen(screen, route: route, ids: ids), coversTheOthers: coversTheOthers)
    }

    func screenChanged(_ id: UUID, to screen: NamedScreen, coversTheOthers: Bool) {
        changePlaces { $0.changeScreen(id, to: screen, coversTheOthers: coversTheOthers, at: $1) }
    }

    func peekedScreenStayed(_ id: UUID) {
        changePlaces { $0.endPeek(id, at: $1) }
    }

    package func screenDisappeared(_ id: UUID) {
        changePlaces { $0.hideScreen(id, at: $1) }
    }

    package func viewAppeared(_ id: UUID, _ name: String, enclosing: [UUID]) {
        changePlaces { places, _ in places.showView(id, name, enclosing: enclosing) }
    }

    package func viewDisappeared(_ id: UUID) {
        changePlaces { places, _ in places.hideView(id) }
    }

    func markIsInWindow(_ id: UUID, _ window: ObjectIdentifier, isHidden: Bool) {
        changePlaces { $0.placeMark(id, in: window, isHidden: isHidden, at: $1) }
    }

    func windowChanged(_ window: ObjectIdentifier, isHidden: Bool) {
        changePlaces { $0.changeWindow(window, isHidden: isHidden, at: $1) }
    }

    /// The marked view controllers, and for a controller the SwiftUI screens, that a mark is inside.
    func markIsInside(_ id: UUID, _ screensAroundIt: [UUID]) {
        changePlaces { $0.surroundMark(id, by: screensAroundIt, at: $1) }
    }

    func settleScreenChanges() {
        changing { settleScreen(in: &$0) }
    }

    func markStorageReleased(_ id: UUID) {
        changePlaces { $0.endMark(id, at: $1) }
    }

    func currentPlaceLabels() -> FSL.Labels {
        lookAtTheControllerMarksIfOnTheMainThread()
        return state.withLockUnchecked { $0.places.labels }
    }

    private func changePlaces(_ change: (inout Places, Date) -> Void) {
        changing { change(&$0.places, now()) }
        RunLoop.main.perform { [self] in changing { settleScreen(in: &$0) } }
    }

    private func settleScreen(in state: inout State) {
        if let (screen, changedAt) = state.places.takeNewScreenInFront() {
            addStep(to: screen, at: changedAt, in: &state)
        }
    }

    private func addStep(to screen: NamedScreen, at time: Date, in state: inout State) {
        if state.recordsTheTrail { state.trail.add(.nav, screen.name, data: screen.stepData, at: time) }
    }

    func configureTraces(_ limits: [String: TraceLimits]) {
        state.withLockUnchecked { $0.traceLimits = limits }
    }

    package func startTrace(named name: String) -> Trace {
        state.withLockUnchecked { state in
            let limits = state.traceLimits[name]
            let run = Trace(name: name, limits: limits, client: self, elapsed: elapsed)
            guard limits != nil, state.isInBackground != true else { return run }
            state.judgedRuns.append(run)
            if observesSystem, !state.isCheckingTraces {
                state.isCheckingTraces = true
                Task.detached(priority: .utility) {
                    while self.checkTraces() {
                        try? await Task.sleep(for: .seconds(1))
                    }
                }
            }
            return run
        }
    }

    func takeFromJudgedRuns(_ run: Trace) -> Bool {
        state.withLockUnchecked { state in
            guard let index = state.judgedRuns.firstIndex(where: { $0 === run }) else { return false }
            state.judgedRuns.remove(at: index)
            return true
        }
    }

    func write(_ slow: Trace.Slow, of run: Trace) {
        write(
            slow.message(of: run.name), .warning, labels: slow.labels(of: run),
            context: ["timing": slow.timing], attachments: [:]
        )
    }

    @discardableResult
    package func checkTraces() -> Bool {
        let (slow, areRunsLeft) = state.withLockUnchecked { state in
            let slow = state.judgedRuns.compactMap { run in run.slowNow().map { (run, $0) } }
            state.judgedRuns.removeAll { run in slow.contains { $0.0 === run } }
            if state.judgedRuns.isEmpty { state.isCheckingTraces = false }
            return (slow, !state.judgedRuns.isEmpty)
        }
        for (run, report) in slow {
            write(report, of: run)
        }
        return areRunsLeft
    }

    func logError(
        _ message: String,
        _ error: (any Error)?,
        labels: FSL.Labels,
        context: [String: any Encodable & Sendable],
        attachments: [String: Data],
        fileID: String,
        line: Int,
        function: String,
        returnAddresses: some Sequence<NSNumber>
    ) {
        let errorType = error.map(ErrorDescribing.errorType) ?? "Error"
        let description = error.map(ErrorDescribing.description) ?? message
        let payload = LogPayload.ErrorPayload(
            message: description,
            stack: ErrorDescribing.stack(errorType: errorType, description: description, fileID: fileID, line: line, function: function),
            name: errorType,
            cause: error.flatMap(ErrorDescribing.cause),
            nativeStack: NativeStack.text(returnAddresses: returnAddresses)
        )
        var withErrorType: FSL.Labels = ["errorType": errorType]
        withErrorType.merge(labels) { _, given in given }
        write(message, .error, labels: withErrorType, context: context, attachments: attachments, error: payload)
    }

    func sendFeedback(_ text: String, labels: FSL.Labels, attachments: [String: Data]) {
        var marked: FSL.Labels = ["feedback": "true"]
        marked.merge(labels) { _, given in given }
        write(text, .notice, labels: marked, context: [:], attachments: attachments, isFeedback: true)
    }

    func write(
        _ message: String,
        _ severity: LogSeverity,
        labels callLabels: FSL.Labels,
        context: [String: any Encodable & Sendable],
        attachments: [String: Data],
        error: LogPayload.ErrorPayload? = nil,
        isFeedback: Bool = false
    ) {
        if isPreview { return }
        let contextValues = ContextValues.json(of: context)
        changing { state in
            guard let settings = state.settings else {
                Diagnostics.log.error("A log entry is dropped: FSL.configure has not been called")
                return
            }
            if !isFeedback {
                if severity.rank > settings.minSeverity.rank || state.consent == .notGranted { return }
            }
            let writtenAt = now()
            settleScreen(in: &state)

            var labels = Self.standingLabels(settings: settings, state: state)
            labels.merge(callLabels) { _, given in given }
            var sentLabels = Self.withoutMissingValues(labels)

            let trailBeforeThisEntry = state.trail.read(at: writtenAt)
            let actions = state.trail.namesOfActionsSinceTheLastScreen(RateLimiter.actionsInSignature, at: writtenAt)
            let screenInFront = state.places.screenInFront?.name
            if error != nil, state.recordsTheTrail {
                state.trail.addError(sentLabels["errorType"] ?? "UnknownError", at: writtenAt)
            }

            if !isFeedback {
                let signature = error.map {
                    RateLimiter.Signature(
                        errorType: $0.name, message: message, screen: screenInFront, actions: actions,
                        releaseId: sentLabels["releaseId"] ?? "", userId: sentLabels["userId"]
                    )
                }
                let place = RateLimiter.Place(
                    screen: sentLabels["screen"], route: sentLabels["route"], path: sentLabels["path"], appLabels: state.appLabels
                )
                switch state.limiter?.allow(severity, signature: signature, place: place, at: writtenAt) {
                case .send(let repeatKey):
                    if let repeatKey { sentLabels["repeatKey"] = repeatKey }
                case .countedAsRepeat:
                    Diagnostics.log.debug("A repeated error is counted for the next summary")
                    return
                case .budgetSpent:
                    Diagnostics.log.warning("A log entry is dropped: the limit is reached")
                    return
                case .keptForErrors:
                    Diagnostics.log.warning("A log entry is dropped: only errors can use what is left of the limit")
                    return
                case nil:
                    return
                }
            }

            sentLabels["clientEntryId"] = UUID().uuidString

            let carriesTheTrail = !isFeedback || state.consent == .granted
            var payload = LogPayload(
                message: message, severity: severity, labels: sentLabels,
                breadcrumbs: carriesTheTrail ? trailBeforeThisEntry : nil,
                contextValues: contextValues, error: error
            )
            Self.attach(attachments, to: &payload, within: settings.maxAttachmentBytes)
            saveAndSend(
                Entry(payload: payload, writtenAt: writtenAt, isFeedback: isFeedback, consentRefusalsBefore: state.consentRefusals, resetsBefore: state.resets),
                in: &state
            )
        }
    }

    package func connectionStartsAs(isOnline: Bool) {
        state.withLockUnchecked { $0.isOnline = isOnline }
    }

    package func connectionChanged(isOnline: Bool) {
        changing { state in
            guard state.isOnline != isOnline else { return }
            state.isOnline = isOnline
            addToTrail(.state, isOnline ? "connection_back" : "connection_lost", in: &state)
            guard isOnline else { return }
            state.waiting.makeEveryEntryDue()
            sendWhatWaits(&state)
        }
    }

    package func memoryRanShort() {
        changing { state in
            settleScreen(in: &state)
            if state.recordsTheTrail { state.trail.addStateUnlessNewest("memory_warning", at: now()) }
        }
    }

    package func appStartsInFront() {
        state.withLockUnchecked { $0.isInBackground = false }
    }

    package func enteredBackground() {
        visibilityChanged(isInBackground: true)
        sendSummaries(everything: true)
        state.withLockUnchecked { sendWhatWaits(&$0) }
    }

    package func enteredForeground() {
        visibilityChanged(isInBackground: false)
    }

    package func minutePassed() {
        if state.withLock({ $0.isInBackground == true }) { return }
        sendSummaries(everything: false)
        state.withLockUnchecked { sendWhatWaits(&$0) }
    }

    /// Returns once every send already started has reached the log function or failed.
    package func settled() async {
        var waitedFor: Task<Void, Never>?
        while let newest = state.withLockUnchecked({ $0.newestSend }), newest != waitedFor {
            await newest.value
            waitedFor = newest
        }
    }

    package func resetSession() {
        changing { state in
            state.trail.clear()
            state.places.forgetEveryScreenAndView()
            state.limiter = state.limiter.map { RateLimiter(config: $0.config, now: now()) }
            state.waiting.clear()
            forgetReportsAwaitingFiles(&state)
            state.isOnline = nil
            state.isInBackground = nil
            state.resets += 1
        }
    }

    private func visibilityChanged(isInBackground: Bool) {
        changing { state in
            state.judgedRuns = []
            guard state.isInBackground != isInBackground else { return }
            state.isInBackground = isInBackground
            addToTrail(.state, isInBackground ? "app_background" : "app_foreground", in: &state)
        }
    }

    private func apply(_ consent: Consent, to state: inout State) {
        state.consent = consent
        state.waiting.dropped.isCounting = consent != .notGranted
        switch consent {
        case .pending:
            break
        case .granted:
            sendWhatWaits(&state)
        case .notGranted:
            settleScreen(in: &state)
            state.trail.clear()
            if !isPreview { state.waiting.keepOnlyFeedbackAndWithoutItsTrail(at: now()) }
            forgetReportsAwaitingFiles(&state)
            state.limiter?.forgetRepeatCounts()
            state.consentRefusals += 1
            if !isPreview { state.waiting.dropped.forget() }
            if !isPreview { state.runs.deleteEveryRecord() }
            state.recorded = nil
        }
    }

    private func sendSummaries(everything: Bool) {
        if isPreview { return }
        state.withLockUnchecked { state in
            guard let settings = state.settings else { return }
            let writtenAt = now()
            for summary in state.limiter?.summariesDue(everything: everything, at: writtenAt) ?? [] {
                if LogSeverity.warning.rank > settings.minSeverity.rank { continue }
                let payload = Self.payload(of: summary, settings: settings, state: state)
                saveAndSend(
                    Entry(payload: payload, writtenAt: writtenAt, isFeedback: false, consentRefusalsBefore: state.consentRefusals, resetsBefore: state.resets),
                    in: &state
                )
            }
        }
    }

    private static func standingLabels(settings: Settings, state: State) -> FSL.Labels {
        var labels: FSL.Labels = ["appId": settings.appId, "releaseId": settings.releaseId, "userId": state.userId]
        labels.merge(state.places.labels) { _, place in place }
        for (name, value) in DeviceLabels.current {
            labels[FSL.LabelKey(name)] = value
        }
        labels.merge(state.appLabels) { _, app in app }
        labels.merge(state.userLabels) { _, user in user }
        return labels
    }

    /// Every change of what a record holds goes through here, and is on disk when the call returns,
    /// because a run that crashes gets no last word.
    @discardableResult
    private func changing<Result>(_ change: (inout State) -> Result) -> Result {
        lookAtTheControllerMarksIfOnTheMainThread()
        return state.withLockUnchecked { state in
            let result = change(&state)
            keepRecord(&state)
            return result
        }
    }

    /// A controller that came or went in this turn of the main thread is not yet told of, and what
    /// is logged now must name the screen it is logged on.
    private func lookAtTheControllerMarksIfOnTheMainThread() {
        #if canImport(UIKit)
        if Thread.isMainThread { MainActor.assumeIsolated { ControllerMarks.shared.look() } }
        #endif
    }

    private func keepRecord(_ state: inout State) {
        guard state.hangSeverity != nil, let settings = state.settings, state.recordsTheTrail, !isPreview else { return }
        let time = now()
        var placesAsSettled = state.places
        var trail = state.trail
        if let (screen, changedAt) = placesAsSettled.takeNewScreenInFront() {
            trail.add(.nav, screen.name, data: screen.stepData, at: changedAt)
        }
        let labels = Self.withoutMissingValues(Self.standingLabels(settings: settings, state: state))
        let userBefore = state.recorded?.labels["userId"]
        let hasTheUserChanged = state.recorded?.labelsOfAChangedUser != nil || (userBefore != nil && userBefore != labels["userId"])
        var record = RunRecord(
            processId: run.processId, startedAtMilliseconds: startedAt.millisecondsSince1970,
            appVersion: run.appVersion, appBuild: run.appBuild,
            changedAtMilliseconds: state.recorded?.changedAtMilliseconds ?? 0,
            labels: labels,
            trail: trail.read(at: time).map(\.json),
            labelsOfAChangedUser: hasTheUserChanged ? ["userId"] + state.userLabels.keys.map(\.name).sorted() : nil,
            isAskingTheAppForFiles: state.askingForFilesSince == nil ? nil : true
        )
        if record == state.recorded { return }
        var recordedBefore = state.recorded
        recordedBefore?.isAskingTheAppForFiles = record.isAskingTheAppForFiles
        if record != recordedBefore { record.changedAtMilliseconds = time.millisecondsSince1970 }
        state.recorded = record
        state.runs.write(record)
    }

    private func deliverReportsFromBeforeSetup(_ state: inout State) {
        guard let settings = state.settings, let hangSeverity = state.hangSeverity else { return }
        let deliveries = state.reportsBeforeSetup
        state.reportsBeforeSetup = []
        for reports in deliveries {
            let fingerprint = CrashReport.fingerprint(of: reports)
            if state.runs.hasDelivered(fingerprint) { continue }
            for report in reports.sorted(by: { $0.end < $1.end }) where state.consent != .notGranted {
                let severity: LogSeverity = switch report.kind {
                case .crash: .error
                case .freeze: hangSeverity
                }
                if severity.rank > settings.minSeverity.rank { continue }
                deliver(report, severity: severity, settings: settings, in: &state)
            }
            state.runs.rememberDelivered(fingerprint)
        }
    }

    private func deliver(_ report: CrashReport, severity: LogSeverity, settings: Settings, in state: inout State) {
        let record = state.runs.record(
            processId: report.processId, appVersion: report.appVersion, appBuild: report.appBuild,
            startedBy: report.end, notStartedAt: startedAt.millisecondsSince1970
        )
        let entry = Entry(
            payload: payload(of: report, severity: severity, record: record, settings: settings),
            writtenAt: now(), isFeedback: false, consentRefusalsBefore: state.consentRefusals, resetsBefore: state.resets
        )
        let didThatRunDieAskingForFiles = record?.isAskingTheAppForFiles == true
        if let files = state.filesForCrashReports, !didThatRunDieAskingForFiles, !isAskingForFilesOverdue(state) {
            saveHeldBackAndAskForFiles(entry, from: files, in: &state)
        } else {
            saveAndSend(entry, in: &state)
        }
    }

    private func saveHeldBackAndAskForFiles(_ entry: Entry, from files: @escaping @Sendable (LogPayload) -> [String: Data], in state: inout State) {
        state.firstAttemptsQueued.insert(entry.id)
        state.reportsAwaitingFiles[entry.id] = entry
        state.waiting.add(entry, at: now())
        queueThatAsksTheAppForFiles.async { [self] in askForFiles(of: entry.id, from: files) }
    }

    private func askForFiles(of id: String, from files: @Sendable (LogPayload) -> [String: Data]) {
        let report: LogPayload? = changing { state in
            guard let entry = state.reportsAwaitingFiles[id] else { return nil }
            state.askingForFilesSince = elapsed()
            return entry.payload
        }
        guard let report else { return }
        let attachments = files(report)
        changing { state in
            state.askingForFilesSince = nil
            releaseReport(id, with: attachments, in: &state)
        }
    }

    private func releaseReport(_ id: String, with attachments: [String: Data], in state: inout State) {
        guard var entry = state.reportsAwaitingFiles.removeValue(forKey: id), let settings = state.settings else { return }
        state.firstAttemptsQueued.remove(id)
        guard state.waiting.contains(id) else { return }
        let waitsForConsent = state.consent == .pending
        if !waitsForConsent { state.waiting.sendStarts(id) }
        if !attachments.isEmpty {
            Self.attach(attachments, to: &entry.payload, within: settings.maxAttachmentBytes)
            state.waiting.addAttachments(of: entry, at: now())
        }
        if !waitsForConsent { queueTheFirstSend(of: entry, in: &state) }
    }

    private func isAskingForFilesOverdue(_ state: State) -> Bool {
        state.askingForFilesSince.map { elapsed() - $0 >= Self.longestAReportIsHeldForItsFiles } == true
    }

    private func releaseReportsWhoseFilesAreOverdue(_ state: inout State) {
        guard isAskingForFilesOverdue(state), !state.reportsAwaitingFiles.isEmpty else { return }
        Diagnostics.log.warning("The function for the files of a crash report has not returned in a minute; reports go without them")
        for id in state.waiting.ids where state.reportsAwaitingFiles[id] != nil {
            releaseReport(id, with: [:], in: &state)
        }
    }

    private func forgetReportsAwaitingFiles(_ state: inout State) {
        state.firstAttemptsQueued.subtract(state.reportsAwaitingFiles.keys)
        state.reportsAwaitingFiles = [:]
    }

    private func payload(of report: CrashReport, severity: LogSeverity, record: RunRecord?, settings: Settings) -> LogPayload {
        var labels = record?.labels ?? DeviceLabels.current.merging(
            ["appId": settings.appId, "releaseId": "\(report.appVersion)+\(report.appBuild)"]
        ) { _, own in own }
        let isFreeze = report.isFreeze
        if isFreeze {
            let placeLabels = Places().labels.keys.map(\.name)
            for name in placeLabels + (record?.labelsOfAChangedUser ?? []) {
                labels[name] = nil
            }
        }
        labels["errorType"] = report.errorType
        if !isFreeze { labels["errorCategory"] = "crash" }
        labels["sentLate"] = "true"
        labels["clientEntryId"] = UUID().uuidString
        let nativeStack = report.stackLines.joined(separator: "\n")
        return LogPayload(
            message: report.message,
            severity: severity,
            labels: labels,
            breadcrumbs: isFreeze ? nil : record.map { $0.trail.compactMap(LogPayload.Breadcrumb.init) },
            error: LogPayload.ErrorPayload(
                message: report.shortDescription, stack: report.stack(appBinary: run.appBinary), name: report.errorType,
                cause: nil, nativeStack: nativeStack.isEmpty ? nil : nativeStack
            ),
            timestamp: (isFreeze ? report.end : record?.changedAt ?? report.end).iso8601WithMilliseconds
        )
    }

    private static func payload(of summary: RateLimiter.Summary, settings: Settings, state: State) -> LogPayload {
        let signature = summary.signature
        let itsUserIsStillSignedIn = signature.userId != nil && signature.userId == state.userId
        var labels: FSL.Labels = ["appId": settings.appId]
        for (name, value) in DeviceLabels.current {
            labels[FSL.LabelKey(name)] = value
        }
        for (name, value) in summary.place.appLabels {
            labels[name] = value
        }
        if itsUserIsStillSignedIn { labels.merge(state.userLabels) { _, user in user } }
        let firstSeen = summary.firstSeen.iso8601WithMilliseconds
        let lastSeen = summary.lastSeen.iso8601WithMilliseconds
        let ofTheError: FSL.Labels = [
            "releaseId": signature.releaseId,
            "userId": signature.userId,
            "screen": summary.place.screen,
            "route": summary.place.route,
            "path": summary.place.path,
            "view": nil,
            "errorType": signature.errorType,
            "repeatOf": summary.repeatOf,
            "repeatCount": String(summary.repeatCount),
            "firstSeen": firstSeen,
            "lastSeen": lastSeen,
            "clientEntryId": UUID().uuidString,
        ]
        labels.merge(ofTheError) { _, own in own }
        let repeated: JSONValue = .object([
            "count": .integer(Int64(summary.repeatCount)), "firstSeen": .string(firstSeen), "lastSeen": .string(lastSeen),
        ])
        return LogPayload(
            message: "Repeated \(summary.repeatCount) more times: \(signature.message)",
            severity: .warning,
            labels: withoutMissingValues(labels),
            contextValues: ["repeat": repeated],
            timestamp: lastSeen
        )
    }

    private func saveAndSend(_ entry: Entry, in state: inout State) {
        let waitsForConsent = !entry.isFeedback && state.consent == .pending
        if !waitsForConsent { state.waiting.sendStarts(entry.id) }
        state.waiting.add(entry, at: now())
        if !waitsForConsent { queueTheFirstSend(of: entry, in: &state) }
    }

    private func queueTheFirstSend(of entry: Entry, in state: inout State) {
        state.firstAttemptsQueued.insert(entry.id)
        queue(in: &state) { await self.sendForTheFirstTime(entry) }
    }

    private func sendWhatWaits(_ state: inout State) {
        releaseReportsWhoseFilesAreOverdue(&state)
        guard state.settings != nil, !state.isPassQueued,
              state.waiting.ids.contains(where: { !state.firstAttemptsQueued.contains($0) })
        else { return }
        state.isPassQueued = true
        queue(in: &state) { await self.sendWaitingOneAtATime() }
    }

    private func queue(in state: inout State, _ send: @escaping @Sendable () async -> Void) {
        let previous = state.newestSend
        state.newestSend = Task.detached {
            await previous?.value
            await send()
        }
    }

    private func sendForTheFirstTime(_ entry: Entry) async {
        defer { _ = state.withLockUnchecked { $0.firstAttemptsQueued.remove(entry.id) } }
        let ready: (LogPayload, @Sendable (LogPayload) async throws -> Void)? = state.withLockUnchecked { state in
            guard let settings = state.settings, entry.resetsBefore == state.resets else { return nil }
            var payload = entry.payload
            let wasRefusedSince = entry.consentRefusalsBefore != state.consentRefusals
            if entry.isFeedback {
                if wasRefusedSince || state.consent != .granted { payload.breadcrumbs = nil }
            } else if wasRefusedSince {
                return nil
            } else if state.consent == .pending {
                state.firstAttemptsQueued.remove(entry.id)
                return nil
            }
            return (payload, settings.logFunction)
        }
        guard let (payload, logFunction) = ready else {
            state.withLockUnchecked { $0.waiting.sendNotMade(entry.id) }
            return
        }
        if await attempt(payload, id: entry.id, with: logFunction) == nil { await reportDroppedEntries() }
    }

    private func sendWaitingOneAtATime() async {
        let ids = state.withLockUnchecked { state in
            state.isPassQueued = false
            state.waiting.keepWithinLimits(at: now())
            return state.waiting.ids.filter { !state.firstAttemptsQueued.contains($0) }
        }
        for id in ids {
            if !state.withLockUnchecked({ $0.waiting.isDue(id, at: now()) }) { continue }
            let file = state.withLockUnchecked { $0.waiting.attachmentsFile(of: id) }
            let attachmentsOnDisk = file.map(folder.readAttachments) ?? [:]
            let ready: (LogPayload, @Sendable (LogPayload) async throws -> Void)? = state.withLockUnchecked { state in
                guard let settings = state.settings, let found = state.waiting.read(id) else { return nil }
                if !found.isFeedback, state.consent != .granted { return nil }
                var payload = found.entry.payload
                if state.consent != .granted { payload.breadcrumbs = nil }
                payload.attachments = found.attachmentsInMemory ?? attachmentsOnDisk
                payload.nameAsFailed(found.entry.attachmentNames.filter { payload.attachments[$0] == nil })
                payload.markSentLate(writtenAt: found.writtenAt)
                state.waiting.sendStarts(id)
                return (payload, settings.logFunction)
            }
            guard let (payload, logFunction) = ready else { continue }
            guard let failure = await attempt(payload, id: id, with: logFunction) else {
                await reportDroppedEntries()
                continue
            }
            if failure.isRefusal { continue }
            state.withLockUnchecked { $0.waiting.moveToBack(id) }
            return
        }
    }

    /// Sends one waiting entry, a second time without its attachments if it is too large with
    /// them, and returns what failed.
    private func attempt(_ payload: LogPayload, id: String, with logFunction: @Sendable (LogPayload) async throws -> Void) async -> SendFailure? {
        let startedAt = now()
        var payload = payload
        var failure = await send(payload, id: id, with: logFunction)
        if failure?.tooLarge == true, !payload.attachments.isEmpty {
            payload.nameAsFailed(payload.attachments.keys.sorted())
            payload.attachments = [:]
            state.withLockUnchecked { $0.waiting.leaveOutAttachments(of: id, naming: payload.labels["attachmentsFailed"]) }
            failure = await send(payload, id: id, with: logFunction)
        }
        state.withLockUnchecked { $0.waiting.sendEnded(id, failure, startedAt: startedAt) }
        return failure
    }

    private func send(_ payload: LogPayload, id: String, with logFunction: @Sendable (LogPayload) async throws -> Void) async -> SendFailure? {
        do {
            try await logFunction(payload)
            return nil
        } catch {
            if state.withLockUnchecked({ $0.reportedFailures.insert(id).inserted }) {
                Diagnostics.log.error("A log entry could not be sent: \(String(describing: error), privacy: .private)")
            }
            return SendFailure(error)
        }
    }

    private func reportDroppedEntries() async {
        let ready: (LogPayload, DroppedCounts, @Sendable (LogPayload) async throws -> Void)? = changing { state in
            guard let settings = state.settings, !isPreview else { return nil }
            if LogSeverity.warning.rank > settings.minSeverity.rank {
                state.waiting.dropped.forget()
                return nil
            }
            guard state.consent == .granted, let report = state.waiting.dropped.report else { return nil }
            settleScreen(in: &state)
            var labels = Self.withoutMissingValues(Self.standingLabels(settings: settings, state: state))
            labels["clientEntryId"] = UUID().uuidString
            let total = report.counts.total
            var payload = LogPayload(message: "fsl dropped \(total) \(total == 1 ? "entry" : "entries")", severity: .warning, labels: labels)
            payload.dropped = report
            return (payload, report.counts, settings.logFunction)
        }
        guard let (payload, counts, logFunction) = ready else { return }
        let failure = await send(payload, id: payload.labels["clientEntryId"] ?? "", with: logFunction)
        if failure == nil || failure?.isRefusal == true {
            state.withLockUnchecked { $0.waiting.dropped.subtract(counts) }
        }
    }

    private static func withoutMissingValues(_ labels: FSL.Labels) -> [String: String] {
        var present: [String: String] = [:]
        for (key, value) in labels {
            present[key.name] = value
        }
        return present
    }

    private static func attach(_ attachments: [String: Data], to payload: inout LogPayload, within limit: Int) {
        var tooLarge: [String] = []
        var bytesLeft = limit
        for (name, data) in attachments.sorted(by: { $0.key < $1.key }) {
            if data.count <= bytesLeft {
                payload.attachments[name] = data
                bytesLeft -= data.count
            } else {
                tooLarge.append(name)
            }
        }
        if tooLarge.isEmpty { return }
        payload.nameAsFailed(tooLarge)
        Diagnostics.log.warning("Attachments larger than maxAttachmentBytes are left out of a log entry")
    }
}
