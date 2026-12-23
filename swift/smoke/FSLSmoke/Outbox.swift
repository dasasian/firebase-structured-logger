import FirebaseStructuredLogger
import Foundation
import Observation

/// One entry as fsl handed it to the log function, and what became of the send.
struct SentEntry: Identifiable {
    let id: URL
    let title: String
    let result: String
}

/// The log function of this app. A copy of each entry is a file under Documents, so it can be read
/// on the phone, shared to the Mac and symbolicated there.
@MainActor
@Observable
final class Outbox {
    static let shared = Outbox()

    private(set) var entries: [SentEntry] = []

    private let folder = URL.documentsDirectory.appending(path: "sent")

    private init() {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        reload()
    }

    var files: [URL] { entries.map(\.id) }

    func clear() {
        files.forEach { try? FileManager.default.removeItem(at: $0) }
        reload()
    }

    /// Throws where the entry was not taken, so that fsl keeps it and tries again.
    func take(_ payload: LogPayload) async throws {
        do {
            if UserDefaults.standard.bool(forKey: "offline") { throw SendFailure("offline switch is on") }
            let result = try await send(payload)
            save(payload, result: result)
        } catch {
            save(payload, result: "not sent: \(error.localizedDescription)")
            throw error
        }
    }

    private func save(_ payload: LogPayload, result: String) {
        let written: [String: Any] = ["result": result, "entry": payload.jsonObject]
        let name = payload.labels["clientEntryId"] ?? UUID().uuidString
        do {
            try JSONSerialization.data(withJSONObject: written, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
                .write(to: folder.appending(path: "\(name).json"), options: .atomic)
        } catch {
            print("could not save an entry: \(error)")
        }
        reload()
    }

    private func reload() {
        let found = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        entries = found
            .map { file in (file: file, changed: (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
            .sorted { $0.changed > $1.changed }
            .map { file, _ in
                let written = (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: Any]
                let entry = written?["entry"] as? [String: Any]
                let severity = entry?["severity"] as? String ?? "?"
                return SentEntry(id: file, title: "\(severity) \(entry?["message"] as? String ?? "unreadable")", result: written?["result"] as? String ?? "")
            }
    }
}
