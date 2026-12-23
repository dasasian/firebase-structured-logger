import Foundation

extension LogPayload {
    /// One step of the trail.
    public struct Breadcrumb: Sendable {
        /// What sort of step it is.
        public enum Kind: String, Sendable {
            /// A screen came in front.
            case nav
            /// The person did something the app marked.
            case action
            /// Something became so: the connection lost, the app in the background, memory short.
            case state
            /// An error that reached the logger, or that the code handled.
            case error
        }

        /// When, in milliseconds since 1970.
        public let timestamp: Int64
        /// What sort of step it is.
        public let type: Kind
        /// The screen, the action, the state or the error's type.
        public let name: String
        /// The `route` and `path` of a `nav` step, where the screen has them. Empty otherwise.
        public let data: [String: String]

        var json: JSONValue {
            var fields: [String: JSONValue] = ["timestamp": .integer(timestamp), "type": .string(type.rawValue), "name": .string(name)]
            if !data.isEmpty { fields["data"] = .object(data.mapValues(JSONValue.string)) }
            return .object(fields)
        }
    }
}

struct Trail {
    static let stepsKept = 50
    static let stepAge: TimeInterval = 5 * 60

    private var steps: [LogPayload.Breadcrumb] = []

    mutating func add(_ type: LogPayload.Breadcrumb.Kind, _ name: String, data: [String: String] = [:], at now: Date) {
        steps.append(LogPayload.Breadcrumb(timestamp: now.millisecondsSince1970, type: type, name: name, data: data))
        dropExpired(at: now)
        steps = Array(steps.suffix(Self.stepsKept))
    }

    mutating func addError(_ name: String, at now: Date) {
        if let newest = steps.last, newest.type == .error, newest.name == name { return }
        add(.error, name, at: now)
    }

    mutating func addStateUnlessNewest(_ name: String, at now: Date) {
        dropExpired(at: now)
        if let newest = steps.last, newest.type == .state, newest.name == name { return }
        add(.state, name, at: now)
    }

    mutating func read(at now: Date) -> [LogPayload.Breadcrumb] {
        dropExpired(at: now)
        return steps
    }

    mutating func namesOfActionsSinceTheLastScreen(_ count: Int, at now: Date) -> [String] {
        read(at: now).reversed().prefix { $0.type != .nav }.filter { $0.type == .action }.prefix(count).reversed().map(\.name)
    }

    mutating func clear() {
        steps = []
    }

    private mutating func dropExpired(at now: Date) {
        let cutoff = now.addingTimeInterval(-Self.stepAge).millisecondsSince1970
        steps.removeAll { $0.timestamp <= cutoff }
    }
}
