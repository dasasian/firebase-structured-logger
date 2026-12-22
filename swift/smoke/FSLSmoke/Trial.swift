/// One button each. The raw value is the name `-press` takes at launch.
enum Trial: String, CaseIterable {
    case syncError, asyncError, asyncNetwork, asyncDecoding, deepInAsync, shapeOneLine, shapeAddresses, shapeReportLocation, crash, freeze, measureThrows

    var title: String {
        switch self {
        case .syncError: "Log an error (synchronous)"
        case .asyncError: "Log an error thrown deep in async"
        case .asyncNetwork: "Real URLSession failure deep in async"
        case .asyncDecoding: "Real JSONDecoder failure deep in async"
        case .deepInAsync: "Log from deep inside async"
        case .shapeOneLine: "Shape 1: one compiler line"
        case .shapeAddresses: "Shape 2: raw address stack"
        case .shapeReportLocation: "Shape 3: reportLocation"
        case .crash: "Crash"
        case .freeze: "Freeze for 10 seconds"
        case .measureThrows: "Measure the cost of a throw"
        }
    }

    @MainActor
    func run() {
        switch self {
        case .syncError: startSyncTrial(shape: .addresses, sentence: "smoke: synchronous save failed")
        case .asyncError: Task { await startAsyncTrial(.ownError, sentence: "smoke: async refresh failed") }
        case .asyncNetwork: Task { await startAsyncTrial(.network, sentence: "smoke: async network failed") }
        case .asyncDecoding: Task { await startAsyncTrial(.decoding, sentence: "smoke: async decoding failed") }
        case .deepInAsync: Task { await startDeepAsyncTrial() }
        case .shapeOneLine: startSyncTrial(shape: .oneLine, sentence: "smoke: shape one line")
        case .shapeAddresses: startSyncTrial(shape: .addresses, sentence: "smoke: shape raw addresses")
        case .shapeReportLocation: startSyncTrial(shape: .reportLocation, sentence: "smoke: shape report location")
        case .crash: startCrashTrial()
        case .freeze: startFreezeTrial()
        case .measureThrows: RecordStore.shared.note(throwCostReport())
        }
    }
}
