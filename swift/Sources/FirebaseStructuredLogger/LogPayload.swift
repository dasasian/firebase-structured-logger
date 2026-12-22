import Foundation

/// One entry as fsl's log function takes it. It is `Encodable` for an app that sends JSON, and an
/// app that calls a Firebase callable passes `jsonObject`: the callable accepts this struct when the
/// app compiles and then refuses it on every send.
public struct LogPayload: Encodable, Sendable {
    var message: String
    var severity: LogSeverity
    var labels: [String: String]
    var breadcrumbs: [Breadcrumb]?
    var context: [String: JSONValue]?
    var error: ErrorPayload?
    var attachments: [String: Data] = [:]
    var timestamp: String?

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
        jsonPayload["context"] = context.map(JSONValue.object)
        jsonPayload["error"] = error?.json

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

struct ErrorPayload: Sendable {
    var message: String
    var stack: String
    var name: String
    var cause: String?
    var nativeStack: String?

    var json: JSONValue {
        var fields: [String: JSONValue] = ["message": .string(message), "stack": .string(stack), "name": .string(name)]
        fields["cause"] = cause.map(JSONValue.string)
        fields["nativeStack"] = nativeStack.map(JSONValue.string)
        return .object(fields)
    }
}

enum JSONValue: Codable, Sendable {
    case null
    case bool(Bool)
    case integer(Int64)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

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
