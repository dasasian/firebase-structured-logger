/// Whether the person agreed to the app collecting data. The app decides how and when to ask.
///
/// Feedback is sent in every case, because the person wrote it and pressed Send.
public enum Consent: Sendable {
    /// Not asked yet. The trail is kept and entries wait on the phone. Feedback goes without the trail.
    case pending
    /// The trail is recorded and entries are sent, with those that waited.
    case granted
    /// No trail is recorded and the one there is emptied. Entries are not sent, and those that
    /// waited are deleted, with the counts of repeats. Feedback goes without the trail.
    case notGranted
}

/// How serious an entry is. The raw values are Cloud Logging's.
public enum LogSeverity: String, Codable, Sendable {
    /// Something failed.
    case error = "ERROR"
    /// Something is wrong and the app went on.
    case warning = "WARNING"
    /// What `FSL.sendFeedback` sends.
    case notice = "NOTICE"
    /// Sent only where the severity floor lets it through.
    case info = "INFO"
    /// Sent only where the severity floor lets it through.
    case debug = "DEBUG"

    var isLessSevereThanError: Bool { self != .error }

    var rank: Int {
        switch self {
        case .error: 0
        case .warning: 1
        case .notice: 2
        case .info: 3
        case .debug: 4
        }
    }
}

/// How many entries may go out, and when repeats of one error are only counted. The budget and the
/// counts are of one run of the app. Feedback is under none of these limits.
public struct RateLimitConfig: Sendable {
    let burstLimit: Int
    let rechargeSecondsPerLog: Int
    let reservedForErrors: Int
    let duplicateLimit: Int
    let summaryIntervalMinutes: Int

    /// - Parameters:
    ///   - burstLimit: How many entries can go at once.
    ///   - rechargeSecondsPerLog: After a burst, how many seconds before one more can go.
    ///   - reservedForErrors: How many of `burstLimit` only errors may use. More than half of
    ///     `burstLimit` counts as half.
    ///   - duplicateLimit: How many full copies of one error go before it is only counted.
    ///   - summaryIntervalMinutes: How long after the first counted repeat the count is sent. It is
    ///     also sent when the app goes to the background.
    public init(
        burstLimit: Int = 50,
        rechargeSecondsPerLog: Int = 60,
        reservedForErrors: Int = 10,
        duplicateLimit: Int = 3,
        summaryIntervalMinutes: Int = 60
    ) {
        self.burstLimit = burstLimit
        self.rechargeSecondsPerLog = rechargeSecondsPerLog
        self.reservedForErrors = reservedForErrors
        self.duplicateLimit = duplicateLimit
        self.summaryIntervalMinutes = summaryIntervalMinutes
    }
}
