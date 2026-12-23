import Foundation

struct Entry: Sendable {
    var payload: LogPayload
    let writtenAt: Date
    let isFeedback: Bool
    let refusalsBefore: Int
    let resetsBefore: Int

    var id: String { payload.labels["clientEntryId"] ?? "" }
}

struct StoredEntry: Codable, Sendable {
    var payload: LogPayload
    let attachmentNames: [String]

    private enum CodingKeys: CodingKey {
        case payload, attachmentNames
    }

    init(payload: LogPayload, attachmentNames: [String]) {
        self.payload = payload
        self.attachmentNames = attachmentNames
    }

    init(from decoder: any Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        guard let payload = try LogPayload(json: fields.decode(JSONValue.self, forKey: .payload)) else {
            throw DecodingError.dataCorruptedError(forKey: .payload, in: fields, debugDescription: "not a log entry")
        }
        self.init(payload: payload, attachmentNames: try fields.decodeIfPresent([String].self, forKey: .attachmentNames) ?? [])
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
    private var items: [Item] = []
    private var isLoaded = false

    init(folder: FolderOutOfBackups) {
        self.folder = folder
    }

    var count: Int { items.count }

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
        for file in files where !known.contains(file.name) {
            folder.delete(file.name)
        }
        keepWithinLimits(at: now)
    }

    mutating func add(_ entry: Entry, at now: Date) {
        load(at: now)
        var withoutAttachments = entry.payload
        withoutAttachments.attachments = [:]
        let attachments = entry.payload.attachments
        let stored = StoredEntry(payload: withoutAttachments, attachmentNames: attachments.keys.sorted())
        var item = Item(
            id: entry.id, position: nextPosition, writtenAtMilliseconds: entry.writtenAt.millisecondsSince1970,
            isFeedback: entry.isFeedback, bytes: 0
        )
        do {
            let text = try JSONEncoder().encode(stored)
            try folder.write(text, to: item.entryFile)
            item.bytes = text.count
            let attachedBytes = attachments.values.reduce(0) { $0 + $1.count }
            if !attachments.isEmpty, item.bytes + attachedBytes <= Self.byteLimit {
                item.bytes += attachedBytes
                folder.writeAttachmentsLater(attachments, to: item.attachmentsFile)
            }
        } catch {
            Diagnostics.log.error("A log entry could not be saved, and waits in memory: \(String(describing: error), privacy: .private)")
            item.onlyInMemory = (stored, attachments)
            item.bytes = attachments.values.reduce(0) { $0 + $1.count }
        }
        items.append(item)
        keepWithinLimits(at: now)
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
            remove(item.id)
        }
        var bytes = items.reduce(0) { $0 + $1.bytes }
        while items.count > Self.countLimit || bytes > Self.byteLimit {
            guard let oldest = items.min(by: { ($0.writtenAtMilliseconds, $0.position) < ($1.writtenAtMilliseconds, $1.position) }) else { return }
            bytes -= oldest.bytes
            remove(oldest.id)
        }
    }

    mutating func clear() {
        folder.waitForAttachments()
        for file in folder.files() {
            folder.delete(file.name)
        }
        items = []
        isLoaded = true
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
