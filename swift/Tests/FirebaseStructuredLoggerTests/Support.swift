@testable import FirebaseStructuredLogger
import Foundation
import os
import XCTest

final class TestClock: Sendable {
    static let sessionStart = Date(timeIntervalSince1970: 1_893_456_000)
    private let seconds = OSAllocatedUnfairLock(initialState: 0.0)
    private let dateChange = OSAllocatedUnfairLock(initialState: 0.0)

    var now: Date { Self.sessionStart.addingTimeInterval(seconds.withLock { $0 } + dateChange.withLock { $0 }) }
    var elapsed: Duration { .milliseconds(Int64((seconds.withLock { $0 } * 1000).rounded())) }

    func changeThePhonesDate(by value: Double) { dateChange.withLock { $0 += value } }

    func set(_ value: Double) { seconds.withLock { $0 = value } }
    func advance(_ value: Double) { seconds.withLock { $0 += value } }
}

final class Outbox: Sendable {
    struct Refused: Error {}

    private struct State {
        var delivered: [LogPayload] = []
        var refused: [LogPayload] = []
        var works = true
        var alwaysRefused: Set<String> = []
        var holds = false
        var held: [CheckedContinuation<Void, Never>] = []
        var started = 0
    }

    private let state = OSAllocatedUnfairLock(initialState: State())

    var delivered: [LogPayload] { state.withLock { $0.delivered } }
    var refused: [LogPayload] { state.withLock { $0.refused } }
    var messages: [String] { delivered.map(\.message) }
    var started: Int { state.withLock { $0.started } }

    var works: Bool {
        get { state.withLock { $0.works } }
        set { state.withLock { $0.works = newValue } }
    }

    func alwaysRefuse(_ message: String) { _ = state.withLock { $0.alwaysRefused.insert(message) } }

    func hold() { state.withLock { $0.holds = true } }

    func release() {
        let held = state.withLock { state in
            state.holds = false
            defer { state.held = [] }
            return state.held
        }
        held.forEach { $0.resume() }
    }

    func waitUntilStarted(_ count: Int) async {
        while started < count { await Task.yield() }
    }

    func send(_ payload: LogPayload) async throws {
        await withCheckedContinuation { continuation in
            let goesOn = state.withLock { state in
                state.started += 1
                if state.holds { state.held.append(continuation) }
                return !state.holds
            }
            if goesOn { continuation.resume() }
        }
        try state.withLock { state in
            if state.works, !state.alwaysRefused.contains(payload.message) {
                state.delivered.append(payload)
            } else {
                state.refused.append(payload)
                throw Refused()
            }
        }
    }
}

extension LogPayload {
    var trail: [String] { (breadcrumbs ?? []).map { "\($0.type.rawValue):\($0.name)" } }
}

func temporaryFolder() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "fsl-tests-\(UUID().uuidString)", directoryHint: .isDirectory)
}

class FSLTestCase: XCTestCase {
    var clock = TestClock()
    var outbox = Outbox()
    var folder = temporaryFolder()
    var client = FSLClient(folder: temporaryFolder())

    override func setUp() {
        super.setUp()
        clock = TestClock()
        outbox = Outbox()
        folder = temporaryFolder()
        startNewClient()
    }

    override func tearDown() async throws {
        await client.settled()
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder.path(percentEncoded: false))
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.removeItem(at: URL(filePath: "\(folder.path(percentEncoded: false).dropLast())-runs"))
        try await super.tearDown()
    }

    @discardableResult
    func startNewClient(environment: [String: String] = [:]) -> FSLClient {
        client = FSLClient(now: { [clock] in clock.now }, elapsed: { [clock] in clock.elapsed }, environment: environment, folder: folder)
        FSLClient.replaceShared(with: client)
        return client
    }

    func configure(
        _ consent: Consent = .granted,
        minSeverity: LogSeverity? = nil,
        limits: RateLimitConfig = RateLimitConfig(),
        maxAttachmentBytes: Int = 7_000_000,
        releaseId: String = "1.0.0"
    ) {
        FSL.configure(
            appId: "example-app", releaseId: releaseId, consent: consent, minSeverity: minSeverity,
            rateLimitOptions: limits, maxAttachmentBytes: maxAttachmentBytes
        ) { [outbox] in try await outbox.send($0) }
    }

    @discardableResult
    func sent(isolation: isolated (any Actor)? = #isolation) async -> [LogPayload] {
        await client.settled()
        return outbox.delivered
    }
}
