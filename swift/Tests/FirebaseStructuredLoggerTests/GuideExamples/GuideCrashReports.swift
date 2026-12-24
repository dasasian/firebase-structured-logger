import FirebaseStructuredLogger
import Foundation

func startCrashReports() {
    let logs = URL.cachesDirectory.appending(path: "logs")
    let logOfThisRun = "\(Int(Date.now.timeIntervalSince1970)).txt"
    FSL.setLabels(["logFile": logOfThisRun])
    FSL.enableCrashReports(attachments: { report in
        guard let logOfThatRun = report.labels["logFile"],
              let log = try? Data(contentsOf: logs.appending(path: logOfThatRun))
        else { return [:] }
        return ["log.txt": log]
    })
}
