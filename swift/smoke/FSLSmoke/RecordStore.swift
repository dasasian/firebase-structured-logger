import CryptoKit
import Foundation
import Observation

/// One line of the list: an entry to send, a report as it arrived, or a note of a button press.
struct Record: Codable, Identifiable, Sendable {
    var id: String
    var arrivedAt: String
    var title: String
    var sentAt: String?
    var sendProblem: String?
    var payload: LogPayload?
    var reportFile: String?
}

enum ReportSource: String {
    case delivered, past, newAPI, file
}

/// Everything is a file under Documents, so it outlives the run and can be shared off the phone.
@MainActor
@Observable
final class RecordStore {
    static let shared = RecordStore()

    private(set) var records: [Record] = []
    @ObservationIgnored private var sending = false

    private let recordFolder = URL.documentsDirectory.appending(path: "records")
    private let reportFolder = URL.documentsDirectory.appending(path: "reports")

    private init() {
        for folder in [recordFolder, reportFolder] {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let files = (try? FileManager.default.contentsOfDirectory(at: recordFolder, includingPropertiesForKeys: nil)) ?? []
        records = files
            .compactMap { try? JSONDecoder().decode(Record.self, from: Data(contentsOf: $0)) }
            .sorted { $0.id > $1.id }
    }

    var sharedFiles: [URL] {
        records.map(file(of:)) + records.compactMap { $0.reportFile.map { reportFolder.appending(path: $0) } }
    }

    func file(of record: Record) -> URL {
        recordFolder.appending(path: "\(record.id).json")
    }

    func note(_ title: String) {
        add(title: title)
    }

    func log(_ payload: LogPayload) {
        add(title: payload.message, payload: payload)
        sendWaiting()
    }

    /// Saves the bytes as they arrived, once: a report seen again among the past ones is skipped.
    func receiveReport(_ data: Data, source: ReportSource) {
        let name = "report-\(Self.fingerprint(of: data)).json"
        let file = reportFolder.appending(path: name)
        guard !FileManager.default.fileExists(atPath: file.path) else { return }
        do {
            try data.write(to: file, options: .atomic)
        } catch {
            note("Could not save a report: \(error.localizedDescription)")
            return
        }
        add(title: "MetricKit report (\(source.rawValue))", reportFile: name)
        for payload in reportPayloads(in: data) {
            log(payload)
        }
    }

    func sendWaiting() {
        guard !sending else { return }
        sending = true
        Task {
            var tried = Set<String>()
            while let record = records.last(where: { $0.payload != nil && $0.sentAt == nil && !tried.contains($0.id) }) {
                tried.insert(record.id)
                let problem = await send(record.payload!)
                update(record.id) {
                    $0.sendProblem = problem
                    if problem == nil { $0.sentAt = Self.now() }
                }
            }
            sending = false
        }
    }

    private func add(title: String, payload: LogPayload? = nil, reportFile: String? = nil) {
        let arrived = Self.now()
        let record = Record(
            id: "\(arrived)-\(UUID().uuidString.prefix(8))",
            arrivedAt: arrived,
            title: title,
            payload: payload,
            reportFile: reportFile
        )
        records.insert(record, at: 0)
        save(record)
    }

    private func update(_ id: String, _ change: (inout Record) -> Void) {
        guard let index = records.firstIndex(where: { $0.id == id }) else { return }
        change(&records[index])
        save(records[index])
    }

    private func save(_ record: Record) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        do {
            try encoder.encode(record).write(to: file(of: record), options: .atomic)
        } catch {
            print("could not save a record: \(error)")
        }
    }

    private static func now() -> String {
        Date.now.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    private static func fingerprint(of data: Data) -> String {
        let object = try? JSONSerialization.jsonObject(with: data)
        let stable = object.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .sortedKeys) }
        return SHA256.hash(data: stable ?? data).prefix(8).map { String(format: "%02x", $0) }.joined()
    }
}
