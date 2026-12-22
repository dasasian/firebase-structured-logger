/// The wire shape of `LogPayload` in `src/shared/types.ts`, as far as the trial uses it.
struct LogPayload: Codable, Sendable {
    var message: String
    var severity = "ERROR"
    var labels: [String: String]
    var jsonPayload: JSONPayload
}

struct JSONPayload: Codable, Sendable {
    var error: ErrorDetail?
    var context: Context?
    /// Set only for the `reportLocation` shape, which Error Reporting reads with no stack.
    var type: String?
    var serviceContext: [String: String]?
    /// The address lines, in the shape that must not put them where Error Reporting looks.
    var nativeStack: String?

    enum CodingKeys: String, CodingKey {
        case error, context, serviceContext, nativeStack
        case type = "@type"
    }
}

struct ErrorDetail: Codable, Sendable {
    var message: String
    /// Where the error was logged. The receiver gives this one to Error Reporting.
    var stack: String?
    var thrownStack: String?
    var name: String
    var code: Int?
    var cause: String?
}

struct Context: Codable, Sendable {
    var file: String?
    var line: Int?
    var function: String?
    var reportLocation: ReportLocation?
    var reportedFrom: String?
    var reportedUntil: String?
    var offsetRule: String?
}

struct ReportLocation: Codable, Sendable {
    var filePath: String
    var lineNumber: Int
    var functionName: String
}
