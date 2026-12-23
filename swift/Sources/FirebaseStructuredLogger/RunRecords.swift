import Foundation

/// What one run leaves on the phone for the report of its crash: its labels and its trail as they
/// last were, and what tells the run apart.
struct RunRecord: Codable, Equatable, Sendable {
    let processId: Int32
    let startedAtMilliseconds: Int64
    let appVersion: String
    let appBuild: String
    var changedAtMilliseconds: Int64
    var labels: [String: String]
    var trail: [JSONValue]
    /// The names of the labels that said who the user was, once that has changed within the run.
    var labelsOfAChangedUser: [String]?
    /// `true` while the app's function for the files of a crash report runs. A record left with it is
    /// of a run that ended in that function.
    var isAskingTheAppForFiles: Bool?

    var changedAt: Date { Date(timeIntervalSince1970: Double(changedAtMilliseconds) / 1000) }
}

/// The records of the newest runs, one file each, and the fingerprints of the reports already
/// turned into entries.
struct RunRecords {
    static let runsKept = 5
    static let deliveriesRemembered = 50

    private static let recordPrefix = "run-"
    private static let deliveredFile = "delivered.json"

    let folder: FolderOutOfBackups
    private var hasMadeRoom = false

    init(folder: FolderOutOfBackups) {
        self.folder = folder
    }

    mutating func write(_ record: RunRecord) {
        let name = Self.fileName(of: record)
        if !hasMadeRoom {
            hasMadeRoom = true
            recordNames().filter { $0 != name }.dropLast(Self.runsKept - 1).forEach(folder.delete)
        }
        do {
            try folder.write(JSONEncoder().encode(record), to: name)
        } catch {
            Diagnostics.log.error("The record for crash reports could not be written: \(String(describing: error), privacy: .private)")
        }
    }

    /// The record of the run a report is from: the newest of the same version and build that had
    /// started when the report's time range ended. With a `processId`, only a run that had it;
    /// without one, never the run asking.
    func record(processId: Int32?, appVersion: String, appBuild: String, startedBy end: Date, notStartedAt current: Int64) -> RunRecord? {
        recordNames().reversed().lazy
            .compactMap { try? JSONDecoder().decode(RunRecord.self, from: folder.read($0)) }
            .first { record in
                record.appVersion == appVersion && record.appBuild == appBuild
                    && record.startedAtMilliseconds <= end.millisecondsSince1970
                    && (processId.map { record.processId == $0 } ?? (record.startedAtMilliseconds != current))
            }
    }

    mutating func deleteEveryRecord() {
        recordNames().forEach(folder.delete)
    }

    func hasDelivered(_ fingerprint: String) -> Bool {
        delivered().contains(fingerprint)
    }

    func rememberDelivered(_ fingerprint: String) {
        let newest = Array((delivered() + [fingerprint]).suffix(Self.deliveriesRemembered))
        try? folder.write(JSONEncoder().encode(newest), to: Self.deliveredFile)
    }

    private func delivered() -> [String] {
        (try? JSONDecoder().decode([String].self, from: folder.read(Self.deliveredFile))) ?? []
    }

    private func recordNames() -> [String] {
        folder.files().map(\.name).filter { $0.hasPrefix(Self.recordPrefix) }.sorted()
    }

    private static func fileName(of record: RunRecord) -> String {
        let started = String(record.startedAtMilliseconds)
        let padded = String(repeating: "0", count: max(0, 15 - started.count)) + started
        return "\(recordPrefix)\(padded)-\(record.processId).json"
    }
}
