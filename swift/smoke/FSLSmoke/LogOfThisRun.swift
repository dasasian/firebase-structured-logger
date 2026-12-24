import FirebaseStructuredLogger
import Foundation

/// The app's own log, one file for each run, as an app that has one would keep it.
enum LogOfThisRun {
    private static let folder = URL.cachesDirectory.appending(path: "logs")

    /// Starts this run's file and names it in a label, so that a crash report can find it.
    static func start() {
        let name = "\(Int(Date().timeIntervalSince1970)).txt"
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try Data("the log of the run \(name)\n".utf8).write(to: folder.appending(path: name))
        } catch {
            print("could not start the log: \(error)")
        }
        FSL.setLabels(["logFile": name])
    }

    /// With `-crashInFiles YES` it crashes the app, as a mistake in an app's own function would.
    @Sendable
    static func files(for report: LogPayload) -> [String: Data] {
        if UserDefaults.standard.bool(forKey: "crashInFiles") { fatalError("smoke: the function for the files failed") }
        guard let name = report.labels["logFile"], let log = try? Data(contentsOf: folder.appending(path: name)) else { return [:] }
        return ["log.txt": log]
    }
}
