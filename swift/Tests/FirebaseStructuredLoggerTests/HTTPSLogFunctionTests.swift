@testable import FirebaseStructuredLogger
import Foundation
import os
import XCTest

private typealias LogFunction = @Sendable (LogPayload) async throws -> Void

private final class Counter: Sendable {
    private let count = OSAllocatedUnfairLock(initialState: 0)

    func next() -> Int {
        count.withLock {
            $0 += 1
            return $0
        }
    }
}

private final class TimeLimitSpy: URLProtocol {
    static let seen = OSAllocatedUnfairLock(initialState: [TimeInterval]())

    override class func canInit(with request: URLRequest) -> Bool {
        seen.withLock { $0.append(request.timeoutInterval) }
        return false
    }
}

@MainActor private final class SignedInUser {
    var token = "from-the-main-actor"
}

final class HTTPSLogFunctionTests: FSLTestCase {
    private var servers: [LocalServer] = []

    override func tearDown() async throws {
        servers.forEach { $0.stop() }
        servers = []
        try await super.tearDown()
    }

    private func server(_ answer: LocalServer.Answer = .status(204)) throws -> LocalServer {
        let server = try LocalServer(answer: answer)
        servers.append(server)
        return server
    }

    private var waitingCount: Int {
        let files = (try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []
        return files.filter { $0.hasSuffix(".entry") }.count
    }

    private func configure(sendingWith logFunction: @escaping LogFunction) {
        FSL.configure(appId: "example-app", releaseId: "1.0.0", consent: .granted, logFunction: logFunction)
    }

    private func logOne(with logFunction: @escaping LogFunction, _ message: String = "one entry") async {
        startFresh()
        configure(sendingWith: logFunction)
        FSL.warning(message)
        await client.settled()
    }

    private func startFresh() {
        try? FileManager.default.removeItem(at: folder)
        startNewClient()
    }

    private func aMinutePasses() async {
        clock.advance(60)
        client.minutePassed()
        await client.settled()
    }

    func testTheRequestIsAPostOfExactlyTheEntryAsJSON() async throws {
        let receiver = try server()
        let send = FSL.httpsLogFunction(receiver.url)
        let handed = OSAllocatedUnfairLock<LogPayload?>(initialState: nil)
        configure(sendingWith: { payload in
            handed.withLock { $0 = payload }
            try await send(payload)
        })
        FSL.warning("Überprüfung ✓ 日本", context: ["total": 3], attachments: ["note.txt": Data("grüße".utf8)])
        await client.settled()

        XCTAssertEqual(receiver.requests.count, 1)
        let request = try XCTUnwrap(receiver.requests.first)
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.path, "/fsl-client-logs")
        XCTAssertEqual(request.headers["content-type"], "application/json")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.body) as? NSDictionary)
        let entry = try XCTUnwrap(handed.withLock { $0 })
        XCTAssertEqual(body, entry.jsonObject as NSDictionary)
        XCTAssertEqual(body["message"] as? String, "Überprüfung ✓ 日本")
        XCTAssertEqual((body["attachments"] as? [String: String])?["note.txt"], Data("grüße".utf8).base64EncodedString())
        XCTAssertEqual(waitingCount, 0)
    }

    func testAfterASuccessTheEntryNoLongerWaits() async throws {
        for status in [200, 204] {
            let receiver = try server(.status(status))
            await logOne(with: FSL.httpsLogFunction(receiver.url))
            XCTAssertEqual(receiver.requests.count, 1, "\(status)")
            XCTAssertEqual(waitingCount, 0, "\(status)")
        }
    }

    func testAfterARefusalOrARedirectTheEntryStillWaits() async throws {
        for status in [401, 500, 301, 302, 303, 307, 308] {
            let receiver = try server(.status(status))
            await logOne(with: FSL.httpsLogFunction(receiver.url, token: { "secret" }, headers: { ["X-Own": "secret"] }))
            XCTAssertEqual(waitingCount, 1, "\(status)")
            XCTAssertGreaterThanOrEqual(receiver.requests.count, 1, "\(status)")
            XCTAssertEqual(receiver.requests.filter { $0.path == "/elsewhere" }.count, 0, "\(status): nothing, so no header, goes to the target")
        }
    }

    func testAnUnreachableServerLeavesTheEntryWaiting() async throws {
        let gone = try server()
        let url = gone.url
        gone.stop()
        await logOne(with: FSL.httpsLogFunction(url))
        XCTAssertEqual(waitingCount, 1)
    }

    func testASilentServerLeavesTheEntryWaiting() async throws {
        let silent = try server(.silence)
        let started = Date()
        await logOne(with: FSL.httpsLogFunction(silent.url, token: nil, headers: nil, idleSecondsAllowed: 1))
        XCTAssertLessThan(Date().timeIntervalSince(started), 15)
        XCTAssertEqual(silent.requests.count, 1)
        XCTAssertEqual(waitingCount, 1)
    }

    func testThePublicFunctionGivesAServerAMinuteOfSilence() async throws {
        let receiver = try server()
        URLProtocol.registerClass(TimeLimitSpy.self)
        defer { URLProtocol.unregisterClass(TimeLimitSpy.self) }
        TimeLimitSpy.seen.withLock { $0 = [] }
        await logOne(with: FSL.httpsLogFunction(receiver.url))
        XCTAssertEqual(TimeLimitSpy.seen.withLock { Set($0) }, [60])
    }

    func testWhenTokenOrHeadersThrowsNothingIsSentAndTheEntryWaits() async throws {
        struct NotSignedIn: Error {}
        let receiver = try server()
        await logOne(with: FSL.httpsLogFunction(receiver.url, token: { throw NotSignedIn() }))
        XCTAssertEqual(waitingCount, 1)
        await logOne(with: FSL.httpsLogFunction(receiver.url, token: { "t" }, headers: { throw NotSignedIn() }))
        XCTAssertEqual(waitingCount, 1)
        XCTAssertEqual(receiver.requests.count, 0)
    }

    func testTokenAndHeadersAreAskedForEachSend() async throws {
        let receiver = try server(.status(500))
        let tokens = Counter()
        let headers = Counter()
        await logOne(with: FSL.httpsLogFunction(
            receiver.url,
            token: { "token-\(tokens.next())" },
            headers: { ["X-Firebase-AppCheck": "check-\(headers.next())"] }
        ))
        receiver.answer = .status(204)
        await aMinutePasses()
        XCTAssertEqual(receiver.requests.map { $0.headers["authorization"] }, ["Bearer token-1", "Bearer token-2"])
        XCTAssertEqual(receiver.requests.map { $0.headers["x-firebase-appcheck"] }, ["check-1", "check-2"])
        XCTAssertEqual(waitingCount, 0)
    }

    func testWithNoTokenThereIsNoAuthorizationHeader() async throws {
        let receiver = try server()
        await logOne(with: FSL.httpsLogFunction(receiver.url))
        await logOne(with: FSL.httpsLogFunction(receiver.url, token: { nil }))
        await logOne(with: FSL.httpsLogFunction(receiver.url, token: { "" }))
        XCTAssertEqual(receiver.requests.count, 3)
        XCTAssertEqual(receiver.requests.compactMap { $0.headers["authorization"] }, [])
    }

    func testAHeaderTheAppGivesReplacesFslsOwnWhateverItsCase() async throws {
        let receiver = try server()
        await logOne(with: FSL.httpsLogFunction(
            receiver.url,
            token: { "from-token" },
            headers: { ["AUTHORIZATION": "Custom own", "content-type": "text/plain"] }
        ))
        XCTAssertEqual(receiver.requests.first?.headers["authorization"], "Custom own")
        XCTAssertEqual(receiver.requests.first?.headers["content-type"], "text/plain")
    }

    @MainActor func testItIsMadeAndUsedFromTheMainActor() async throws {
        let receiver = try server()
        let user = SignedInUser()
        let send = FSL.httpsLogFunction(receiver.url, token: { await user.token })
        FSL.configure(appId: "example-app", releaseId: "1.0.0", consent: .granted, logFunction: send)
        FSL.warning("from the main actor")
        await client.settled()
        XCTAssertEqual(receiver.requests.first?.headers["authorization"], "Bearer from-the-main-actor")
    }
}
