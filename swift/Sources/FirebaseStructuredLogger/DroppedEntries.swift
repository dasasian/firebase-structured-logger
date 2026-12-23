import Foundation

/// How many entries the client gave up on, by why, as `jsonPayload.droppedEntries` holds them.
struct DroppedCounts: Codable, Equatable, Sendable {
    var refused = 0
    var expired = 0
    var noRoom = 0

    var total: Int { refused + expired + noRoom }

    var json: JSONValue {
        .object(["refused": .integer(Int64(refused)), "expired": .integer(Int64(expired)), "noRoom": .integer(Int64(noRoom))])
    }
}

struct DroppedReport: Codable, Sendable {
    var counts = DroppedCounts()
    var lastAnswer: String?
}

/// What has been dropped and not yet reported, in a file beside the waiting entries, or in memory
/// where that cannot be written.
struct DroppedEntries {
    static let fileName = "dropped.json"

    enum Reason: String {
        case refused, expired, noRoom

        var count: WritableKeyPath<DroppedCounts, Int> {
            switch self {
            case .refused: \.refused
            case .expired: \.expired
            case .noRoom: \.noRoom
            }
        }
    }

    private let folder: FolderOutOfBackups
    private var cached: DroppedReport?
    private var isLoaded = false
    private var hasWarned = false
    var isCounting = true

    init(folder: FolderOutOfBackups) {
        self.folder = folder
    }

    /// `nil` when there is nothing to report.
    var report: DroppedReport? {
        mutating get {
            if !isLoaded {
                isLoaded = true
                cached = (try? folder.read(Self.fileName)).flatMap { try? JSONDecoder().decode(DroppedReport.self, from: $0) }
            }
            return cached
        }
    }

    mutating func count(_ reason: Reason, answer: String?) {
        if !hasWarned {
            hasWarned = true
            Diagnostics.log.warning("A log entry that was not sent is dropped (\(reason.rawValue, privacy: .public))")
        }
        guard isCounting else { return }
        var changed = report ?? DroppedReport()
        changed.counts[keyPath: reason.count] += 1
        changed.lastAnswer = answer ?? changed.lastAnswer
        store(changed)
    }

    /// For a report that arrived or was refused: what was dropped since it was written stays.
    mutating func subtract(_ reported: DroppedCounts) {
        guard var remaining = report else { return }
        for reason in [Reason.refused, .expired, .noRoom] {
            remaining.counts[keyPath: reason.count] = max(0, remaining.counts[keyPath: reason.count] - reported[keyPath: reason.count])
        }
        store(remaining.counts.total > 0 ? remaining : nil)
    }

    mutating func forget() {
        if report != nil { store(nil) }
    }

    mutating func reset() {
        store(nil)
        isLoaded = true
        hasWarned = false
    }

    private mutating func store(_ report: DroppedReport?) {
        cached = report
        isLoaded = true
        guard let report else {
            folder.delete(Self.fileName)
            return
        }
        do {
            try folder.write(JSONEncoder().encode(report), to: Self.fileName)
        } catch {
            Diagnostics.log.error("The count of dropped log entries could not be saved: \(String(describing: error), privacy: .private)")
        }
    }
}
