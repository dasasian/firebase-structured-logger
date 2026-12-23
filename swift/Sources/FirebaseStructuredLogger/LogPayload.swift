import Foundation

/// One entry as fsl's log function takes it. It is `Encodable` for an app that sends JSON, and an
/// app that calls a Firebase callable passes `jsonObject`: the callable accepts this struct when the
/// app compiles and then refuses it on every send.
public struct LogPayload: Encodable, Sendable {
    /// The entry's `message`: the sentence of an error, the text of a warning or of feedback.
    public internal(set) var message: String
    /// The entry's `severity`.
    public internal(set) var severity: LogSeverity
    /// Every label of the entry. A label with no value is not there.
    public internal(set) var labels: [String: String]
    /// The trail, oldest step first. `nil` where the entry carries none: a repeat summary, and
    /// feedback sent without consent.
    public internal(set) var breadcrumbs: [Breadcrumb]?
    var contextValues: [String: JSONValue]?
    /// What the entry says about its error. `nil` for an entry that is not an error.
    public internal(set) var error: ErrorPayload?
    /// The attachments that are sent, by name. One too large is not here.
    public internal(set) var attachments: [String: Data] = [:]
    /// The time the entry was written, as ISO 8601 in UTC. `nil` on a first attempt, which gets the
    /// server's time. An entry sent later has it, with the label `sentLate`, and a repeat summary has
    /// the time of the last repeat it counts.
    public internal(set) var timestamp: String?
    var dropped: DroppedReport?

    /// The values given as `context`, as JSON reads them. Empty where the entry has none.
    public var context: [String: Any] {
        (contextValues ?? [:]).mapValues(\.foundationValue)
    }

    /// The same content as the JSON encoding, as dictionaries of strings, numbers and arrays.
    public var jsonObject: [String: Any] {
        guard case .object(let fields) = json else { return [:] }
        return fields.mapValues(\.foundationValue)
    }

    /// Writes the entry as the log function reads it. Attachments are base64 strings.
    public func encode(to encoder: any Encoder) throws {
        try json.encode(to: encoder)
    }

    private var json: JSONValue {
        var jsonPayload: [String: JSONValue] = [:]
        jsonPayload["breadcrumbs"] = breadcrumbs.map { .array($0.map(\.json)) }
        jsonPayload["context"] = contextValues.map(JSONValue.object)
        jsonPayload["error"] = error?.json
        jsonPayload["droppedEntries"] = dropped?.counts.json
        jsonPayload["lastAnswer"] = dropped?.lastAnswer.map(JSONValue.string)

        var fields: [String: JSONValue] = [
            "message": .string(message),
            "severity": .string(severity.rawValue),
            "labels": .object(labels.mapValues(JSONValue.string)),
            "jsonPayload": .object(jsonPayload),
        ]
        if !attachments.isEmpty {
            fields["attachments"] = .object(attachments.mapValues { .string($0.base64EncodedString()) })
        }
        fields["timestamp"] = timestamp.map(JSONValue.string)
        return .object(fields)
    }
}

extension LogPayload {
    /// An entry's `jsonPayload.error`.
    public struct ErrorPayload: Sendable {
        /// The error's own description.
        public let message: String
        /// The error and the place that logged it, as JavaScript writes a stack.
        public let stack: String
        /// The type and the case, `SaveError.diskFull`.
        public let name: String
        /// The underlying error, if there is one.
        public let cause: String?
        /// The call stack as binary, build UUID and offset.
        public let nativeStack: String?

        var json: JSONValue {
            var fields: [String: JSONValue] = ["message": .string(message), "stack": .string(stack), "name": .string(name)]
            fields["cause"] = cause.map(JSONValue.string)
            fields["nativeStack"] = nativeStack.map(JSONValue.string)
            return .object(fields)
        }
    }
}

extension LogPayload {
    /// Reads an entry that waited. Only `message` and `severity` have to be there, so that an entry
    /// saved by another version is still sent; what this version does not know is left out.
    init?(json: JSONValue) {
        guard let fields = json.fields, let message = fields["message"]?.text,
              let severity = fields["severity"]?.text.flatMap(LogSeverity.init)
        else { return nil }
        let jsonPayload = fields["jsonPayload"]?.fields ?? [:]
        self.init(
            message: message,
            severity: severity,
            labels: (fields["labels"]?.fields ?? [:]).compactMapValues(\.text),
            breadcrumbs: jsonPayload["breadcrumbs"]?.values?.compactMap(Breadcrumb.init),
            contextValues: jsonPayload["context"]?.fields,
            error: jsonPayload["error"]?.fields.flatMap(ErrorPayload.init),
            timestamp: fields["timestamp"]?.text
        )
    }

    mutating func markSentLate(writtenAt: Date) {
        labels["sentLate"] = "true"
        timestamp = timestamp ?? writtenAt.iso8601WithMilliseconds
    }

    mutating func nameAsFailed(_ attachmentNames: [String]) {
        if attachmentNames.isEmpty { return }
        labels["attachmentsFailed"] = ([labels["attachmentsFailed"]].compactMap { $0 } + attachmentNames).joined(separator: ",")
    }
}

extension LogPayload.Breadcrumb {
    init?(_ json: JSONValue) {
        guard let fields = json.fields, case .integer(let timestamp)? = fields["timestamp"],
              let type = fields["type"]?.text.flatMap(Kind.init), let name = fields["name"]?.text
        else { return nil }
        self.init(timestamp: timestamp, type: type, name: name, data: (fields["data"]?.fields ?? [:]).compactMapValues(\.text))
    }
}

private extension LogPayload.ErrorPayload {
    init?(_ fields: [String: JSONValue]) {
        guard let message = fields["message"]?.text, let stack = fields["stack"]?.text, let name = fields["name"]?.text else { return nil }
        self.init(message: message, stack: stack, name: name, cause: fields["cause"]?.text, nativeStack: fields["nativeStack"]?.text)
    }
}

enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case integer(Int64)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    var text: String? {
        if case .string(let value) = self { value } else { nil }
    }

    var values: [JSONValue]? {
        if case .array(let values) = self { values } else { nil }
    }

    var fields: [String: JSONValue]? {
        if case .object(let fields) = self { fields } else { nil }
    }

    var foundationValue: Any {
        switch self {
        case .null: NSNull()
        case .bool(let value): value
        case .integer(let value): value
        case .number(let value): value
        case .string(let value): value
        case .array(let values): values.map(\.foundationValue)
        case .object(let fields): fields.mapValues(\.foundationValue)
        }
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int64.self) {
            self = .integer(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .integer(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let values): try container.encode(values)
        case .object(let fields): try container.encode(fields)
        }
    }
}

extension Date {
    var iso8601WithMilliseconds: String {
        formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    var millisecondsSince1970: Int64 {
        Int64((timeIntervalSince1970 * 1000).rounded())
    }
}
