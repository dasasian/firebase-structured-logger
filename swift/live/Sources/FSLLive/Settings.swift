import Foundation

/// How the receiver takes an entry: a Firebase callable's `{data}` form, or the plain entry that
/// `FSL.httpsLogFunction` posts.
enum ReceiverForm: String {
    case callable, plain
}

/// What `typescript/smoke/clientRuns.ts` gives the program, all of it in the environment.
struct Settings: Sendable {
    let url: URL
    let form: ReceiverForm
    let token: String?
    let appId: String
    let releaseId: String
    let runId: String
    let errorMessage: String
    let lateMessage: String
    let feedbackText: String
    let fileName: String

    struct Missing: Error {
        let name: String
    }

    init(_ environment: [String: String]) throws {
        func required(_ name: String) throws -> String {
            guard let value = environment[name], !value.isEmpty else { throw Missing(name: name) }
            return value
        }
        guard let url = URL(string: try required("FSL_SMOKE_URL")) else { throw Missing(name: "FSL_SMOKE_URL") }
        guard let form = ReceiverForm(rawValue: try required("FSL_SMOKE_FORM")) else { throw Missing(name: "FSL_SMOKE_FORM") }
        self.url = url
        self.form = form
        token = environment["FSL_SMOKE_TOKEN"]
        appId = try required("FSL_SMOKE_APP_ID")
        releaseId = try required("FSL_SMOKE_RELEASE_ID")
        runId = try required("FSL_SMOKE_RUN_ID")
        errorMessage = try required("FSL_SMOKE_ERROR_MESSAGE")
        lateMessage = try required("FSL_SMOKE_LATE_MESSAGE")
        feedbackText = try required("FSL_SMOKE_FEEDBACK_TEXT")
        fileName = try required("FSL_SMOKE_FILE_NAME")
    }
}
