private let savedAnswer = Consent.pending
private func signInToken() async throws -> String? { nil }

import FirebaseStructuredLogger
import Foundation

func startLogging() {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "0"
    let build = info?["CFBundleVersion"] as? String ?? "0"
    FSL.configure(
        appId: "my-app",
        releaseId: "\(version)+\(build)",
        consent: savedAnswer,
        logFunction: FSL.httpsLogFunction(
            URL(string: "https://api.example.com/fsl-client-logs")!,
            token: { try await signInToken() }
        )
    )
    FSL.enableCrashReports()
}

func sendReport(_ text: String, screenshot: Data) {
    FSL.sendFeedback(text, attachments: ["screenshot": screenshot])
}
