import Foundation

struct Breadcrumb: Sendable {
    enum Kind: String, Sendable {
        case action
        case state
        case error
    }

    let timestamp: Int64
    let type: Kind
    let name: String

    var json: JSONValue {
        .object(["timestamp": .integer(timestamp), "type": .string(type.rawValue), "name": .string(name)])
    }
}

struct Trail {
    static let stepsKept = 50
    static let stepAge: TimeInterval = 5 * 60

    private var steps: [Breadcrumb] = []

    mutating func add(_ type: Breadcrumb.Kind, _ name: String, at now: Date) {
        steps.append(Breadcrumb(timestamp: now.millisecondsSince1970, type: type, name: name))
        dropExpired(at: now)
        steps = Array(steps.suffix(Self.stepsKept))
    }

    mutating func addError(_ name: String, at now: Date) {
        if let newest = steps.last, newest.type == .error, newest.name == name { return }
        add(.error, name, at: now)
    }

    mutating func read(at now: Date) -> [Breadcrumb] {
        dropExpired(at: now)
        return steps
    }

    mutating func lastActionNames(_ count: Int, at now: Date) -> [String] {
        read(at: now).filter { $0.type == .action }.suffix(count).map(\.name)
    }

    mutating func clear() {
        steps = []
    }

    private mutating func dropExpired(at now: Date) {
        let cutoff = now.addingTimeInterval(-Self.stepAge).millisecondsSince1970
        steps.removeAll { $0.timestamp <= cutoff }
    }
}
