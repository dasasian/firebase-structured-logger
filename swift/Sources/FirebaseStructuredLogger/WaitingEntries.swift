import Foundation

struct Entry: Sendable {
    var payload: LogPayload
    let writtenAt: Date
    let isFeedback: Bool
    let consentRefusalsBefore: Int
    let resetsBefore: Int

    var id: String { payload.labels["clientEntryId"] ?? "" }
}

/// The sends of one entry that failed, and when it may be tried again.
struct FailedSends: Codable, Sendable {
    private static let minutesToWaitAfterEach = [1, 2, 4, 8, 16, 32, 60]
    private static let earlyTimerTick: TimeInterval = 1

    var count: Int
    var lastAnswer: String
    var nextSendAtMilliseconds: Int64?

    static func wait(after count: Int) -> TimeInterval {
        TimeInterval(minutesToWaitAfterEach[max(0, min(count, minutesToWaitAfterEach.count) - 1)] * 60)
    }

    func isDue(at now: Date) -> Bool {
        guard let next = nextSendAtMilliseconds else { return true }
        let left = TimeInterval(next - now.millisecondsSince1970) / 1000
        let wasTheDateSetBack = left > Self.wait(after: count)
        return left <= Self.earlyTimerTick || wasTheDateSetBack
    }
}

struct StoredEntry: Codable, Sendable {
    var payload: LogPayload
    var attachmentNames: [String]
    var failedSends: FailedSends?

    private enum CodingKeys: CodingKey {
        case payload, attachmentNames, failedSends
    }

    init(payload: LogPayload, attachmentNames: [String], failedSends: FailedSends? = nil) {
        self.payload = payload
        self.attachmentNames = attachmentNames
        self.failedSends = failedSends
    }

    init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        guard let payload = try LogPayload(json: fields.decode(JSONValue.self, forKey: .payload)) else {
            throw DecodingError.dataCorruptedError(forKey: .payload, in: fields, debugDescription: "not a log entry")
        }
        self.init(
            payload: payload,
            attachmentNames: try fields.decodeIfPresent([String].self, forKey: .attachmentNames) ?? [],
            failedSends: try? fields.decodeIfPresent(FailedSends.self, forKey: .failedSends)
        )
    }
}

/// The entries whose send has not succeeded, one file each, with the attachments of an entry in a
/// second file. An entry that cannot be written is kept in memory, for this run only. The limits
/// hold for both.
struct WaitingEntries {
    static let countLimit = 50
    static let byteLimit = 50_000_000
    static let ageLimit: TimeInterval = 7 * 24 * 60 * 60

    private struct Item {
        let id: String
        var position: Int
        let writtenAtMilliseconds: Int64
        let isFeedback: Bool
        var bytes: Int
        var onlyInMemory: (entry: StoredEntry, attachments: [String: Data])?
        var failedSendsNotOnDisk: FailedSends?

        var writtenAt: Date { Date(timeIntervalSince1970: Double(writtenAtMilliseconds) / 1000) }
        var entryFile: String { "\(position)_\(writtenAtMilliseconds)_\(id).\(isFeedback ? Self.feedbackFile : Self.otherFile)" }
        var attachmentsFile: String { "\(id).\(Self.attachmentsFileExtension)" }

        static let feedbackFile = "feedback"
        static let otherFile = "entry"
        static let attachmentsFileExtension = "files"

        init(id: String, position: Int, writtenAtMilliseconds: Int64, isFeedback: Bool, bytes: Int) {
            self.id = id
            self.position = position
            self.writtenAtMilliseconds = writtenAtMilliseconds
            self.isFeedback = isFeedback
            self.bytes = bytes
        }

        init?(entryFile name: String, bytes: Int) {
            let nameAndExtension = name.split(separator: ".", omittingEmptySubsequences: false)
            guard nameAndExtension.count == 2, [Self.feedbackFile, Self.otherFile].contains(String(nameAndExtension[1])) else { return nil }
            let parts = nameAndExtension[0].split(separator: "_")
            guard parts.count == 3, let position = Int(parts[0]), let written = Int64(parts[1]) else { return nil }
            self.init(
                id: String(parts[2]), position: position, writtenAtMilliseconds: written,
                isFeedback: nameAndExtension[1] == Self.feedbackFile, bytes: bytes
            )
        }
    }

    struct Found {
        let entry: StoredEntry
        let isFeedback: Bool
        let writtenAt: Date
        let attachmentsInMemory: [String: Data]?
        let attachmentsFile: String
    }

    let folder: FolderOutOfBackups
    var dropped: DroppedEntries
    private var items: [Item] = []
    private var isLoaded = false
    private var idsBeingSent: Set<String> = []
    private var droppedWhileBeingSent: [String: DroppedEntries.Reason] = [:]

    init(folder: FolderOutOfBackups) {
        self.folder = folder
        dropped = DroppedEntries(folder: folder)
    }

    var count: Int { items.count }

    func contains(_ id: String) -> Bool {
        items.contains { $0.id == id }
    }

    var ids: [String] {
        items.sorted { $0.position < $1.position }.map(\.id)
    }

    mutating func load(at now: Date) {
        if isLoaded { return }
        isLoaded = true
        let files = folder.files()
        items = files.compactMap { Item(entryFile: $0.name, bytes: $0.bytes) }
        var known = Set(items.map(\.entryFile))
        for index in items.indices {
            if let attached = files.first(where: { $0.name == items[index].attachmentsFile }) {
                items[index].bytes += attached.bytes
                known.insert(attached.name)
            }
        }
        for file in files where !known.contains(file.name) && file.name != DroppedEntries.fileName {
            folder.delete(file.name)
        }
        keepWithinLimits(at: now)
    }

    mutating func add(_ entry: Entry, at now: Date) {
        load(at: now)
        let (stored, attachments) = Self.storedApart(entry.payload)
        var item = Item(
            id: entry.id, position: nextPosition, writtenAtMilliseconds: entry.writtenAt.millisecondsSince1970,
            isFeedback: entry.isFeedback, bytes: 0
        )
        do {
            let text = try JSONEncoder().encode(stored)
            try folder.write(text, to: item.entryFile)
            item.bytes = text.count
            write(attachments, of: &item)
        } catch {
            Diagnostics.log.error("A log entry could not be saved, and waits in memory: \(String(describing: error), privacy: .private)")
            item.onlyInMemory = (stored, attachments)
            item.bytes = Self.bytes(of: attachments)
        }
        items.append(item)
        keepWithinLimits(at: now)
    }

    /// Gives a saved entry the attachments it did not have when it was written.
    mutating func addAttachments(of entry: Entry, at now: Date) {
        let (stored, attachments) = Self.storedApart(entry.payload)
        replace(entry.id, with: stored)
        guard let index = items.firstIndex(where: { $0.id == entry.id }) else { return }
        if items[index].onlyInMemory != nil {
            items[index].onlyInMemory?.attachments = attachments
            items[index].bytes = Self.bytes(of: attachments)
        } else {
            write(attachments, of: &items[index])
        }
        keepWithinLimits(at: now)
    }

    private static func storedApart(_ payload: LogPayload) -> (StoredEntry, [String: Data]) {
        var withoutAttachments = payload
        withoutAttachments.attachments = [:]
        return (StoredEntry(payload: withoutAttachments, attachmentNames: payload.attachments.keys.sorted()), payload.attachments)
    }

    private static func bytes(of attachments: [String: Data]) -> Int {
        attachments.values.reduce(0) { $0 + $1.count }
    }

    private func write(_ attachments: [String: Data], of item: inout Item) {
        let attachedBytes = Self.bytes(of: attachments)
        if attachments.isEmpty || item.bytes + attachedBytes > Self.byteLimit { return }
        item.bytes += attachedBytes
        folder.writeAttachmentsLater(attachments, to: item.attachmentsFile)
    }

    mutating func read(_ id: String) -> Found? {
        guard let item = items.first(where: { $0.id == id }) else { return nil }
        if let kept = item.onlyInMemory {
            return Found(entry: kept.entry, isFeedback: item.isFeedback, writtenAt: item.writtenAt, attachmentsInMemory: kept.attachments, attachmentsFile: item.attachmentsFile)
        }
        let text: Data
        do {
            text = try folder.read(item.entryFile)
        } catch {
            if (error as? CocoaError)?.code == .fileReadNoSuchFile { remove(id) }
            return nil
        }
        guard let entry = try? JSONDecoder().decode(StoredEntry.self, from: text) else {
            Diagnostics.log.error("A waiting log entry is damaged and is deleted")
            remove(id)
            return nil
        }
        return Found(entry: entry, isFeedback: item.isFeedback, writtenAt: item.writtenAt, attachmentsInMemory: nil, attachmentsFile: item.attachmentsFile)
    }

    func attachmentsFile(of id: String) -> String? {
        items.first { $0.id == id && $0.onlyInMemory == nil }?.attachmentsFile
    }

    mutating func remove(_ id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        delete(items.remove(at: index))
    }

    mutating func moveToBack(_ id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        var moved = items[index]
        moved.position = nextPosition
        if moved.onlyInMemory == nil {
            do {
                try folder.rename(items[index].entryFile, to: moved.entryFile)
            } catch {
                return
            }
        }
        items[index] = moved
    }

    mutating func keepOnlyFeedbackAndWithoutItsTrail(at now: Date) {
        load(at: now)
        for item in items where !item.isFeedback {
            remove(item.id)
        }
        for item in items {
            guard var found = read(item.id)?.entry, found.payload.breadcrumbs != nil else { continue }
            found.payload.breadcrumbs = nil
            replace(item.id, with: found)
        }
    }

    mutating func keepWithinLimits(at now: Date) {
        for item in items where now.timeIntervalSince(item.writtenAt) >= Self.ageLimit {
            drop(item.id, .expired)
        }
        var bytes = items.reduce(0) { $0 + $1.bytes }
        while items.count > Self.countLimit || bytes > Self.byteLimit {
            guard let oldest = items.min(by: { ($0.writtenAtMilliseconds, $0.position) < ($1.writtenAtMilliseconds, $1.position) }) else { return }
            bytes -= oldest.bytes
            drop(oldest.id, .noRoom)
        }
    }

    mutating func isDue(_ id: String, at now: Date) -> Bool {
        failedSends(of: id)?.isDue(at: now) ?? true
    }

    mutating func makeEveryEntryDue() {
        for id in ids {
            guard var failed = failedSends(of: id), failed.nextSendAtMilliseconds != nil else { continue }
            failed.nextSendAtMilliseconds = nil
            keep(failed, of: id)
        }
    }

    mutating func sendStarts(_ id: String) {
        idsBeingSent.insert(id)
    }

    mutating func sendNotMade(_ id: String) {
        idsBeingSent.remove(id)
        if let reason = droppedWhileBeingSent.removeValue(forKey: id) { dropped.count(reason, answer: nil) }
    }

    /// A sent entry is removed, a refused one is removed and counted, and any other waits. One
    /// that was dropped while it was being sent is counted only if it was not sent.
    mutating func sendEnded(_ id: String, _ failure: SendFailure?, startedAt: Date) {
        idsBeingSent.remove(id)
        let reasonItWasDropped = droppedWhileBeingSent.removeValue(forKey: id)
        guard let failure else {
            remove(id)
            return
        }
        if let reasonItWasDropped {
            dropped.count(failure.isRefusal ? .refused : reasonItWasDropped, answer: failure.answer)
        } else if !items.contains(where: { $0.id == id }) {
            return
        } else if failure.isRefusal {
            remove(id)
            dropped.count(.refused, answer: failure.answer)
        } else {
            let count = (failedSends(of: id)?.count ?? 0) + 1
            let next = startedAt.addingTimeInterval(FailedSends.wait(after: count)).millisecondsSince1970
            keep(FailedSends(count: count, lastAnswer: failure.answer, nextSendAtMilliseconds: next), of: id)
        }
    }

    /// Deletes an entry's attachments and has it sent without them from now on, naming them.
    mutating func leaveOutAttachments(of id: String, naming attachmentsFailed: String?) {
        guard let index = items.firstIndex(where: { $0.id == id }), var entry = read(id)?.entry else { return }
        entry.attachmentNames = []
        entry.payload.labels["attachmentsFailed"] = attachmentsFailed
        folder.deleteAttachmentsLater(items[index].attachmentsFile)
        if items[index].onlyInMemory != nil { items[index].onlyInMemory?.attachments = [:] }
        replace(id, with: entry)
    }

    private mutating func drop(_ id: String, _ reason: DroppedEntries.Reason) {
        if idsBeingSent.contains(id) {
            droppedWhileBeingSent[id] = reason
            remove(id)
            return
        }
        let answer = failedSends(of: id)?.lastAnswer
        remove(id)
        dropped.count(reason, answer: answer)
    }

    private mutating func failedSends(of id: String) -> FailedSends? {
        guard let item = items.first(where: { $0.id == id }) else { return nil }
        if let kept = item.failedSendsNotOnDisk { return kept }
        if let kept = item.onlyInMemory { return kept.entry.failedSends }
        return (try? folder.read(item.entryFile)).flatMap { try? JSONDecoder().decode(StoredEntry.self, from: $0) }?.failedSends
    }

    private mutating func keep(_ failed: FailedSends, of id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        if items[index].onlyInMemory != nil {
            items[index].onlyInMemory?.entry.failedSends = failed
            return
        }
        items[index].failedSendsNotOnDisk = failed
        guard var entry = read(id)?.entry else { return }
        entry.failedSends = failed
        do {
            try folder.write(JSONEncoder().encode(entry), to: items[index].entryFile)
            items[index].failedSendsNotOnDisk = nil
        } catch {
            Diagnostics.log.debug("The wait of a log entry could not be saved: \(String(describing: error), privacy: .private)")
        }
    }

    mutating func clear() {
        folder.waitForAttachments()
        for file in folder.files() {
            folder.delete(file.name)
        }
        items = []
        isLoaded = true
        idsBeingSent = []
        droppedWhileBeingSent = [:]
        dropped.reset()
    }

    private var nextPosition: Int {
        (items.map(\.position).max() ?? 0) + 1
    }

    private mutating func replace(_ id: String, with entry: StoredEntry) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        if let attachments = items[index].onlyInMemory?.attachments {
            items[index].onlyInMemory = (entry, attachments)
            return
        }
        do {
            try folder.write(JSONEncoder().encode(entry), to: items[index].entryFile)
        } catch {
            let attachments = folder.readAttachments(items[index].attachmentsFile)
            delete(items[index])
            items[index].onlyInMemory = (entry, attachments)
        }
    }

    private func delete(_ item: Item) {
        if item.onlyInMemory != nil { return }
        folder.delete(item.entryFile)
        folder.deleteAttachmentsLater(item.attachmentsFile)
    }
}
