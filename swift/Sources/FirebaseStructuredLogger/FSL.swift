import Foundation

/// fsl's client for an iOS app. Every call works from any thread, returns at once and keeps its
/// order: an entry is on disk, with its trail and labels, before the call returns, and only the send
/// is later. It is removed when its send has succeeded, so one that could not be sent goes later,
/// after a restart too. A call before `configure` never fails the app: a step is kept, an entry is dropped.
///
/// A coding agent reads `swift/CAPABILITIES.md` of this package first: what each part gives, when it
/// fits, how to add it and the mistakes to avoid. It is in the package's checkout, in an Xcode app under
/// `SourcePackages/checkouts/firebase-structured-logger/` of its DerivedData folder.
public enum FSL {
    /// The name of a label. Plain text always works. An app that writes
    /// `extension FSL.LabelKey { static let orderId: Self = "orderId" }` can write `.orderId`, and a
    /// mistyped name then does not compile.
    public struct LabelKey: Hashable, Sendable, ExpressibleByStringLiteral {
        /// The name the label is sent under, so an app's test can see which labels its code gives.
        public let name: String

        /// The label with this name.
        public init(_ name: String) {
            self.name = name
        }

        /// The label with this name, written as a string literal.
        public init(stringLiteral value: String) {
            name = value
        }
    }

    /// Labels of one call or one user. A `nil` value means "no value": it replaces the label fsl set
    /// itself, and is not sent.
    public typealias Labels = [LabelKey: String?]

    /// Sets fsl up, once, at launch. A second call replaces the first: the trail, the counts and the
    /// waiting entries stay, and the user and the app's labels must be set again. In an Xcode preview nothing is sent. An
    /// app extension is not supported.
    ///
    /// - Parameters:
    ///   - appId: The app's name in the logs.
    ///   - releaseId: The build the entries come from.
    ///   - consent: Whether the person agreed. There is no default, on purpose; see `Consent`.
    ///   - minSeverity: Entries less severe than this are not sent; feedback always is. By default
    ///     `.debug` in a debug build and `.warning` in a release build, as Xcode built the package.
    ///   - rateLimitOptions: How many entries may go, and when repeats are only counted.
    ///   - maxAttachmentBytes: The most one entry's attachments may hold together. One that does not
    ///     fit is left out and named in the label `attachmentsFailed`; the entry is sent.
    ///   - logFunction: Sends one entry; `httpsLogFunction` is a ready one for a log receiver at an
    ///     address. The send failed when it throws. With `EntryRefused` the entry is dropped; with
    ///     any other error it is tried again, after 1, 2, 4, 8, 16 and 32 minutes and then each hour,
    ///     and at once after `configure` and when the connection comes back, for 7 days. At most 50
    ///     entries and 50 MB wait. An entry can arrive twice,
    ///     with the same `clientEntryId`. It is called off the main actor, one entry at a time.
    public static func configure(
        appId: String,
        releaseId: String,
        consent: Consent,
        minSeverity: LogSeverity? = nil,
        rateLimitOptions: RateLimitConfig = RateLimitConfig(),
        maxAttachmentBytes: Int = 7_000_000,
        logFunction: @escaping @Sendable (LogPayload) async throws -> Void
    ) {
        FSLClient.shared.configure(
            appId: appId, releaseId: releaseId, consent: consent, minSeverity: minSeverity,
            rateLimitOptions: rateLimitOptions, maxAttachmentBytes: maxAttachmentBytes, logFunction: logFunction
        )
    }

    /// The web's name. On iOS it is `configure`.
    @available(*, unavailable, renamed: "configure(appId:releaseId:consent:logFunction:)")
    public static func initLogger(appId: String = "", releaseId: String = "", logFunction: Any? = nil, minSeverity: LogSeverity? = nil) {}

    /// Changes the answer at any time. `.granted` sends what waited; `.notGranted` deletes it,
    /// except feedback, which loses its trail. A send that has already started is not called back.
    public static func setConsent(_ consent: Consent) {
        FSLClient.shared.setConsent(consent)
    }

    /// Labels of the whole app, such as the store a tablet belongs to: on every entry from now on,
    /// also before anyone signs in and after `clearUser()`. Adds to those set before; a key with a
    /// `nil` value is removed. Where a `setUser` label or a label of a log call has the same name,
    /// that one wins. They last as long as the run, so set them at each launch; a second `configure`
    /// forgets them, as it does the user. An entry has those of the moment it was written, and a
    /// crash report those at the crash.
    public static func setLabels(_ labels: Labels) {
        FSLClient.shared.setLabels(labels)
    }

    /// The person signed in, with any labels to put on each of their entries.
    public static func setUser(_ userId: String, labels: Labels = [:]) {
        FSLClient.shared.setUser(userId, labels: labels)
    }

    /// Forgets the person and empties the trail, so the next person's report does not carry the last
    /// person's steps. Entries already written keep their user.
    public static func clearUser() {
        FSLClient.shared.clearUser()
    }

    /// Logs an error. `message` says what the app was doing; the error gives the label `errorType`,
    /// its type and case (`SaveError.diskFull`, `URLError.timedOut`), without the values in the
    /// case. A wrapper around this call must take `file`, `line` and `function` and pass them on, or
    /// every error seems to come from the wrapper.
    @inline(never)
    public static func error(
        _ message: String,
        _ error: (any Error)? = nil,
        labels: Labels = [:],
        context: [String: any Encodable & Sendable] = [:],
        attachments: [String: Data] = [:],
        file: String = #fileID,
        line: Int = #line,
        function: String = #function
    ) {
        let insideThisFunctionThenItsCallers = Thread.callStackReturnAddresses
        FSLClient.shared.logError(
            message, error, labels: labels, context: context, attachments: attachments,
            fileID: file, line: line, function: function,
            returnAddresses: insideThisFunctionThenItsCallers.dropFirst()
        )
    }

    /// Logs something wrong that the app went on from.
    public static func warning(
        _ message: String,
        labels: Labels = [:],
        context: [String: any Encodable & Sendable] = [:],
        attachments: [String: Data] = [:]
    ) {
        FSLClient.shared.write(message, .warning, labels: labels, context: context, attachments: attachments)
    }

    /// Sent only where the severity floor lets it through: by default in a debug build.
    public static func info(
        _ message: String,
        labels: Labels = [:],
        context: [String: any Encodable & Sendable] = [:],
        attachments: [String: Data] = [:]
    ) {
        FSLClient.shared.write(message, .info, labels: labels, context: context, attachments: attachments)
    }

    /// Sent only where the severity floor lets it through: by default in a debug build.
    public static func debug(
        _ message: String,
        labels: Labels = [:],
        context: [String: any Encodable & Sendable] = [:],
        attachments: [String: Data] = [:]
    ) {
        FSLClient.shared.write(message, .debug, labels: labels, context: context, attachments: attachments)
    }

    /// Sends what the person wrote. It is under no limit and no severity floor, and is sent whatever
    /// the consent; it carries the trail only when consent is `.granted`.
    public static func sendFeedback(_ text: String, labels: Labels = [:], attachments: [String: Data] = [:]) {
        FSLClient.shared.sendFeedback(text, labels: labels, attachments: attachments)
    }

    /// The labels of where the person is now: `screen`, `route`, `path` and `view`. A feedback form
    /// is a screen too, so take them when the form opens and pass them as `labels` to
    /// `sendFeedback`, where they replace fsl's own. One with no value is there as `nil`, and so
    /// replaces too.
    public static func currentPlaceLabels() -> Labels {
        FSLClient.shared.currentPlaceLabels()
    }

    /// The limits of each trace, by its name. Replaces every limit. Read when a run starts, so set
    /// them before the first. A trace with no limits is never reported.
    public static func configureTraces(_ limits: [String: TraceLimits]) {
        FSLClient.shared.configureTraces(limits)
    }

    /// Runs `body` as one run of the trace `name`, ended when `body` returns or throws. The result
    /// and the error are passed on unchanged, and `body` runs where the caller runs.
    public static func trace<T>(
        _ name: StaticString,
        isolation: isolated (any Actor)? = #isolation,
        _ body: (Trace) async throws -> T
    ) async rethrows -> T {
        let run = startTrace(name)
        defer { run.end() }
        return try await body(run)
    }

    /// One run of the trace `name`, for a flow that begins in one place and ends in another. Call
    /// `end()` when it is over: a run that is not ended is reported as slow once its limit passes.
    public static func startTrace(_ name: StaticString) -> Trace {
        FSLClient.shared.startTrace(named: name.description)
    }

    /// Sends a crash as an `ERROR`, with the trail, screen, labels and release of the run it
    /// happened in, and a freeze the app came back from as a `hangSeverity` entry. A freeze has no
    /// trail and no screen or view: that run went on and nobody knows when in it the app froze, so
    /// its `timestamp` is the end of the time MetricKit reports on, and it has no user if one signed out
    /// or another signed in during that run. Call it at launch, after `configure`. Without it fsl keeps no record of a run and hears nothing.
    ///
    /// A report comes from MetricKit, at a later launch, often the next one, and can take a day or not
    /// come at all. A run with a debugger attached is not reported. MetricKit reports what the
    /// iPhone's owner agreed to share: turn on "Share iPhone Analytics" and "Share With App
    /// Developers" in Settings, Privacy & Security, Analytics & Improvements, to see reports on a
    /// phone of your own. fsl installs no crash handler, so another crash reporter works beside it.
    ///
    /// An app that keeps a log of its own can send it with the report. The report can come a day and
    /// several launches later, so the app finds the right file by a label it set in that run:
    ///
    ///     FSL.setLabels(["logFile": logFile])
    ///     FSL.enableCrashReports(attachments: { report in
    ///         guard let name = report.labels["logFile"],
    ///               let log = try? Data(contentsOf: logs.appending(path: name)) else { return [:] }
    ///         return ["log": log]
    ///     })
    ///
    /// - Parameters:
    ///   - hangSeverity: How much a freeze matters. Below `minSeverity`, freezes are not sent.
    ///   - attachments: Files to send with a report, by name; `maxAttachmentBytes` holds for them as
    ///     for every attachment. It gets the report as it will be sent, with the labels of the run
    ///     that crashed or froze. It is called once for each report, oldest first, one at a time and
    ///     off the main thread, so it may call fsl; while consent is `.pending` too, and never when
    ///     it is `.notGranted`. The report is saved before the call, so a function that crashes the
    ///     app costs the files and not the report, and is not asked about that crash. A report is
    ///     held for it for a minute: after that it goes without files, as do those behind it. A
    ///     second call of `enableCrashReports` replaces the function for the reports that come after.
    public static func enableCrashReports(
        hangSeverity: LogSeverity = .warning, attachments: (@Sendable (LogPayload) -> [String: Data])? = nil
    ) {
        FSLClient.shared.enableCrashReports(hangSeverity: hangSeverity, attachments: attachments)
    }

    /// Sends an error, a warning and an info entry labelled `errorType: fsl-verify`, to check a new
    /// setup. The info entry goes only where the severity floor lets it through.
    public static func sendTestLog() {
        let labels: Labels = ["errorType": "fsl-verify"]
        error("[fsl-verify] Test error — logging pipeline check", labels: labels, context: ["test": true])
        warning("[fsl-verify] Test warning", labels: labels)
        info("[fsl-verify] Test info", labels: labels)
    }

    /// Steps of the trail said from code. A name is fixed in the code, so it cannot hold an email or
    /// an id.
    public enum bc {
        /// The person did something, `refresh_menu`.
        public static func action(_ name: StaticString) {
            FSLClient.shared.addStep(action: name.description)
        }

        /// Something is now so, `cart_emptied`.
        public static func state(_ name: StaticString) {
            FSLClient.shared.addStep(state: name.description)
        }

        /// An error the code handled and did not log, named by its type. Not for an error the app
        /// logs: that one adds its own step.
        public static func handledError(_ error: any Error) {
            FSLClient.shared.addStep(handledError: error)
        }
    }
}
