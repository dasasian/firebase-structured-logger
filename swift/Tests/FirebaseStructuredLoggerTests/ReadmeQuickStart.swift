private let hasAgreed = true
private func signInToken() async throws -> String? { nil }

import FirebaseStructuredLogger
import Foundation

func startLogging() {
    FSL.configure(
        appId: "my-app",
        releaseId: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "dev",
        consent: hasAgreed ? .granted : .pending,
        logFunction: FSL.httpsLogFunction(
            URL(string: "https://api.example.com/fsl-client-logs")!,
            token: { try await signInToken() }
        )
    )
    FSL.enableCrashReports()
}
