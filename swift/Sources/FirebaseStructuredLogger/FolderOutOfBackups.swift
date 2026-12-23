import Foundation

/// A folder of fsl's: the waiting entries, or the records of runs. It is left out of backups, and its
/// files can be read and written once the phone has been unlocked after it started, locked or not.
/// Attachments are written, read and deleted on a queue of their own, in the order asked.
final class FolderOutOfBackups: Sendable {
    static let ofWaitingEntries = URL.applicationSupportDirectory.appending(path: "FirebaseStructuredLogger/waiting", directoryHint: .isDirectory)
    static let ofRuns = URL.applicationSupportDirectory.appending(path: "FirebaseStructuredLogger/runs", directoryHint: .isDirectory)

    private let url: URL
    private let attachmentQueue = DispatchQueue(label: "FirebaseStructuredLogger.attachments", qos: .utility)

    init(_ url: URL) {
        self.url = url
    }

    func files() -> [(name: String, bytes: Int)] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: url.path(percentEncoded: false))) ?? []
        return names.map { name in
            let attributes = try? FileManager.default.attributesOfItem(atPath: file(name).path(percentEncoded: false))
            return (name, attributes?[.size] as? Int ?? 0)
        }
    }

    func write(_ data: Data, to name: String) throws {
        try makeTheFolder()
        try data.write(to: file(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func read(_ name: String) throws -> Data {
        try Data(contentsOf: file(name))
    }

    func delete(_ name: String) {
        try? FileManager.default.removeItem(at: file(name))
    }

    func rename(_ name: String, to newName: String) throws {
        try FileManager.default.moveItem(at: file(name), to: file(newName))
    }

    func writeAttachmentsLater(_ attachments: [String: Data], to name: String) {
        attachmentQueue.async { [self] in
            do {
                try write(PropertyListEncoder.binary.encode(attachments), to: name)
            } catch {
                Diagnostics.log.error("Attachments could not be saved: \(String(describing: error), privacy: .private)")
            }
        }
    }

    func readAttachments(_ name: String) -> [String: Data] {
        attachmentQueue.sync {
            (try? PropertyListDecoder().decode([String: Data].self, from: read(name))) ?? [:]
        }
    }

    func deleteAttachmentsLater(_ name: String) {
        attachmentQueue.async { [self] in delete(name) }
    }

    func waitForAttachments() {
        attachmentQueue.sync {}
    }

    private func file(_ name: String) -> URL {
        url.appending(path: name, directoryHint: .notDirectory)
    }

    private func makeTheFolder() throws {
        if FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) { return }
        try FileManager.default.createDirectory(
            at: url, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        var folder = url
        var leftOutOfBackups = URLResourceValues()
        leftOutOfBackups.isExcludedFromBackup = true
        try folder.setResourceValues(leftOutOfBackups)
    }
}

private extension PropertyListEncoder {
    static var binary: PropertyListEncoder {
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        return encoder
    }
}
