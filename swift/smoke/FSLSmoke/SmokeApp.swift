import FirebaseStructuredLogger
import SwiftUI

/// The launch arguments of the Simulator: `-press syncError,crash`, `-consent pending`, `-offline YES`.
@main
struct SmokeApp: App {
    @State private var hasRunLaunchArguments = false

    init() {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        FSL.configure(appId: "fsl-smoke", releaseId: "\(version)+\(build)", consent: ConsentChoice.saved.consent) { payload in
            try await Outbox.shared.take(payload)
        }
        LogOfThisRun.start()
        FSL.enableCrashReports(attachments: LogOfThisRun.files)
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .task { runLaunchArguments() }
        }
    }

    /// Once in a run: SwiftUI starts the list's task again when a full-screen camera closes.
    private func runLaunchArguments() {
        if hasRunLaunchArguments { return }
        hasRunLaunchArguments = true
        let names = UserDefaults.standard.string(forKey: "press")?.split(separator: ",") ?? []
        for trial in names.compactMap({ Trial(rawValue: String($0)) }) {
            FSL.bc.action(trial.step)
            trial.run()
        }
    }
}

enum ConsentChoice: String, CaseIterable {
    case pending, granted, notGranted

    static var saved: ConsentChoice {
        UserDefaults.standard.string(forKey: "consent").flatMap(ConsentChoice.init) ?? .granted
    }

    var consent: Consent {
        switch self {
        case .pending: .pending
        case .granted: .granted
        case .notGranted: .notGranted
        }
    }
}
