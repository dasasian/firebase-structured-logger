import FirebaseStructuredLogger
import Foundation

func setTraceLimits() {
    FSL.configureTraces([
        "load_menu": TraceLimits(warnAfter: .seconds(3), steps: ["fetch": .seconds(1)]),
        "sync": TraceLimits(steps: ["upload": .seconds(10)]),
    ])
}

func loadMenu(from address: URL) async throws -> Data {
    try await FSL.trace("load_menu") { trace in
        try await trace.step("fetch") {
            try await URLSession.shared.data(from: address).0
        }
    }
}

func sync(upload: (@escaping @Sendable ((any Error)?) -> Void) -> Void) {
    let trace = FSL.startTrace("sync")
    let uploading = trace.startStep("upload")
    upload { error in
        uploading.end(error)
        trace.end()
    }
}
