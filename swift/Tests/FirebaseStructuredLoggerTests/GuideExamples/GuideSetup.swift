import FirebaseStructuredLogger
import Foundation

func setUpLogging() {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "0"
    let build = info?["CFBundleVersion"] as? String ?? "0"
    let answer = UserDefaults.standard.object(forKey: "sharesDiagnostics") as? Bool
    FSL.configure(
        appId: "my-app",
        releaseId: "\(version)+\(build)",
        consent: answer.map { $0 ? Consent.granted : .notGranted } ?? .pending,
        logFunction: FSL.httpsLogFunction(URL(string: "https://api.example.com/fsl-client-logs")!)
    )
}
