import Foundation

extension FSL {
    /// Throw this from a `logFunction` of your own when the server will never take the entry. The
    /// entry is then dropped at once and counted in the report of dropped entries. With `tooLarge`
    /// it is first sent once more without its attachments.
    ///
    /// Throw it only for an answer that no later send can change. Offline, a server that is down
    /// (5xx), an expired sign-in (401, 403) and a wrong address (404) can all pass: for those throw
    /// any other error, and the entry waits.
    public struct EntryRefused: Error, Sendable {
        /// What the server said.
        public let answer: String
        /// The entry is too large: it is sent once more without its attachments.
        public let tooLarge: Bool

        /// `answer` is what the server said, as a status or a short code. It is written to the logs,
        /// cut at 100 characters, so it must hold no personal data.
        public init(_ answer: String, tooLarge: Bool = false) {
            self.answer = answer
            self.tooLarge = tooLarge
        }
    }
}

/// The status of an answer that is no success and no refusal.
struct LogNotAccepted: Error {
    let status: Int
}

struct SendFailure: Sendable {
    private static let answerCharactersKept = 100
    private static let callableErrorDomain = "com.firebase.functions"
    private static let callableInvalidArgumentCode = 3

    /// A status, or the type and code of an error, never an error's description.
    let answer: String
    let isRefusal: Bool
    let tooLarge: Bool

    init(_ thrown: any Error) {
        let said: String
        var isRefusal = false
        var tooLarge = false
        let bridged = thrown as NSError
        if let refused = thrown as? FSL.EntryRefused {
            (said, isRefusal, tooLarge) = (refused.answer, true, refused.tooLarge)
        } else if bridged.domain == Self.callableErrorDomain {
            said = "\(bridged.domain) \(bridged.code)"
            isRefusal = bridged.code == Self.callableInvalidArgumentCode
        } else if let notAccepted = thrown as? LogNotAccepted {
            said = String(notAccepted.status)
        } else {
            said = ErrorDescribing.errorType(of: thrown)
        }
        answer = String(said.prefix(Self.answerCharactersKept))
        self.isRefusal = isRefusal
        self.tooLarge = tooLarge
    }
}
