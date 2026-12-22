import SwiftUI

@main
struct SmokeApp: App {
    @Environment(\.scenePhase) private var scenePhase
    private let reports = ReportReceiver()

    init() {
        UserDefaults.standard.register(defaults: [throwHookSetting: true])
        applyThrowHookSetting()
        reports.start()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .task { runLaunchArguments() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { RecordStore.shared.sendWaiting() }
        }
    }

    private func runLaunchArguments() {
        if let path = UserDefaults.standard.string(forKey: "report"),
           let data = FileManager.default.contents(atPath: path) {
            RecordStore.shared.receiveReport(data, source: .file)
        }
        let names = UserDefaults.standard.string(forKey: "press")?.split(separator: ",") ?? []
        for name in names {
            Trial(rawValue: String(name))?.run()
        }
    }
}
