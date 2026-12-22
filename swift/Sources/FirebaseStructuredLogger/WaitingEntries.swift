import Foundation

struct Entry: Sendable {
    var payload: LogPayload
    let writtenAt: Date
    let isFeedback: Bool
    let refusalsBefore: Int
    let resetsBefore: Int

    var approximateBytes: Int {
        var withoutAttachments = payload
        withoutAttachments.attachments = [:]
        let text = (try? JSONEncoder().encode(withoutAttachments).count) ?? 0
        return payload.attachments.values.reduce(text) { $0 + $1.count * 4 / 3 }
    }

    func markedAsSentLate() -> Entry {
        var late = self
        late.payload.labels["sentLate"] = "true"
        late.payload.timestamp = payload.timestamp ?? writtenAt.iso8601WithMilliseconds
        return late
    }
}

struct WaitingEntries {
    static let countLimit = 50
    static let byteLimit = 50_000_000
    static let ageLimit: TimeInterval = 7 * 24 * 60 * 60

    private var entries: [(entry: Entry, bytes: Int)] = []

    var count: Int { entries.count }

    mutating func add(_ entry: Entry, at now: Date) {
        entries.append((entry, entry.approximateBytes))
        keepWithinLimits(at: now)
    }

    mutating func takeAll(at now: Date) -> [Entry] {
        keepWithinLimits(at: now)
        defer { entries = [] }
        return entries.map(\.entry).sorted { $0.writtenAt < $1.writtenAt }
    }

    mutating func clear() {
        entries = []
    }

    private mutating func keepWithinLimits(at now: Date) {
        entries.removeAll { now.timeIntervalSince($0.entry.writtenAt) >= Self.ageLimit }
        entries.sort { $0.entry.writtenAt < $1.entry.writtenAt }
        var bytes = entries.reduce(0) { $0 + $1.bytes }
        while entries.count > Self.countLimit || bytes > Self.byteLimit {
            bytes -= entries.removeFirst().bytes
        }
    }
}
