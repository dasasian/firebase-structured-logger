/// One button each. The raw value is the name `-press` takes at launch.
enum Trial: String, CaseIterable {
    case syncError, asyncError, asyncNetwork, asyncDecoding, deepInAsync, camera, mail, message, locked, crash, freeze

    var title: String {
        switch self {
        case .syncError: "Log an error (synchronous)"
        case .asyncError: "Log an error thrown deep in async"
        case .asyncNetwork: "Real URLSession failure deep in async"
        case .asyncDecoding: "Real JSONDecoder failure deep in async"
        case .deepInAsync: "Log from deep inside async"
        case .camera: "Open the camera for a moment"
        case .mail: "Open a mail for a moment"
        case .message: "Open a message for a moment"
        case .locked: "Warn in 20 seconds (lock the phone)"
        case .crash: "Crash"
        case .freeze: "Freeze for 10 seconds"
        }
    }

    var step: StaticString {
        switch self {
        case .syncError: "log_sync_error"
        case .asyncError: "log_async_error"
        case .asyncNetwork: "log_network_error"
        case .asyncDecoding: "log_decoding_error"
        case .deepInAsync: "log_deep_in_async"
        case .camera: "open_camera"
        case .mail: "open_mail"
        case .message: "open_message"
        case .locked: "warn_while_locked"
        case .crash: "crash_app"
        case .freeze: "freeze_app"
        }
    }

    @MainActor
    func run() {
        switch self {
        case .syncError: startSyncTrial(sentence: "smoke: synchronous save failed")
        case .asyncError: Task { await startAsyncTrial(.ownError, sentence: "smoke: async refresh failed") }
        case .asyncNetwork: Task { await startAsyncTrial(.network, sentence: "smoke: async network failed") }
        case .asyncDecoding: Task { await startAsyncTrial(.decoding, sentence: "smoke: async decoding failed") }
        case .deepInAsync: Task { await startDeepAsyncTrial() }
        case .camera: Task { await startCameraTrial() }
        case .mail: Task { await startMailTrial() }
        case .message: Task { await startMessageTrial() }
        case .locked: Task { await startLockedTrial() }
        case .crash: startCrashTrial()
        case .freeze: startFreezeTrial()
        }
    }
}
