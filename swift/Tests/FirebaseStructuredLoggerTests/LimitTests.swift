@testable import FirebaseStructuredLogger
import Foundation
import XCTest

final class LimitTests: FSLTestCase {
    func testAfterThreeCopiesAnErrorIsCountedAndTheCountGoesAfterAnHour() async throws {
        configure()
        FSL.setUser("user-1", labels: ["plan": "pro"])
        for second in 1...5 {
            clock.set(Double(second))
            FSL.error("Out of stock", PlainStructError(), labels: ["screen": "Checkout"])
        }
        clock.set(3600 + 3)
        client.minutePassed()
        var entries = await sent()
        XCTAssertEqual(entries.count, 3, "the hour runs from the first counted repeat")
        clock.set(3600 + 4)
        client.minutePassed()
        entries = await sent()
        XCTAssertEqual(entries.count, 4)

        let summary = try XCTUnwrap(entries.last)
        XCTAssertEqual(summary.message, "Repeated 2 more times: Out of stock")
        XCTAssertEqual(summary.severity, .warning)
        XCTAssertNil(summary.breadcrumbs)
        XCTAssertNil(summary.error)
        XCTAssertEqual(summary.timestamp, "2030-01-01T00:00:05.000Z")
        XCTAssertEqual(summary.labels["repeatOf"], entries[0].labels["repeatKey"])
        XCTAssertEqual(summary.labels["repeatCount"], "2")
        XCTAssertEqual(summary.labels["firstSeen"], "2030-01-01T00:00:04.000Z")
        XCTAssertEqual(summary.labels["errorType"], "PlainStructError")
        XCTAssertEqual(summary.labels["screen"], "Checkout")
        XCTAssertEqual(summary.labels["userId"], "user-1")
        XCTAssertEqual(summary.labels["plan"], "pro")
        XCTAssertNil(summary.labels["sentLate"])
    }

    func testASummaryDoesNotTakeTheLabelsOfAnotherUser() async {
        configure()
        FSL.setUser("user-1", labels: ["plan": "pro"])
        for _ in 0..<4 { FSL.error("broke", PlainStructError()) }
        FSL.setUser("user-2", labels: ["plan": "free"])
        client.enteredBackground()
        let summary = await sent().last
        XCTAssertEqual(summary?.labels["userId"], "user-1")
        XCTAssertNil(summary?.labels["plan"])
    }

    func testTheLastThreeActionsTellTwoErrorsApart() async {
        configure()
        func failAfter(_ actions: String...) {
            resetActions(actions)
            FSL.error("Total is wrong", PlainStructError())
        }
        failAfter("a")
        failAfter("b")
        failAfter("a", "b", "c")
        failAfter("x", "a", "b", "c")
        failAfter("x", "d", "b", "c")
        let keys = await sent().map { $0.labels["repeatKey"] ?? "" }
        guard keys.count == 5 else { return XCTFail("five errors on five paths are all sent in full: \(keys.count)") }
        XCTAssertEqual(Set(keys).count, 4)
        XCTAssertEqual(keys[2], keys[3])
    }

    private func resetActions(_ actions: [String]) {
        client.clearUser()
        actions.forEach { client.addStep(action: $0) }
    }

    func testTheReleaseIsPartOfWhatMakesARepeat() async {
        configure()
        for _ in 0..<3 { FSL.error("broke", PlainStructError()) }
        configure(releaseId: "2.0.0")
        FSL.error("broke", PlainStructError())
        let entries = await sent()
        XCTAssertEqual(entries.count, 4)
    }

    func testTheBudgetKeepsAPartForErrorsAndRecharges() async {
        configure()
        for _ in 0..<41 { FSL.warning("slow") }
        for index in 0..<11 { FSL.error("timed out \(index)", PlainStructError()) }
        var entries = await sent()
        XCTAssertEqual(entries.filter { $0.severity == .warning }.count, 40)
        XCTAssertEqual(entries.filter { $0.severity == .error }.count, 10)
        clock.advance(60)
        FSL.warning("no room")
        FSL.error("room", PlainStructError())
        entries = await sent()
        XCTAssertEqual(entries.count, 51)
        XCTAssertEqual(entries.last?.message, "room")
    }

    func testMoreThanHalfTheBurstKeptForErrorsCountsAsHalf() async {
        configure(limits: RateLimitConfig(burstLimit: 4, reservedForErrors: 4))
        for index in 0..<4 { FSL.warning("w\(index)") }
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["w0", "w1"])
    }

    func testFeedbackPassesEveryLimit() async {
        configure(minSeverity: .error, limits: RateLimitConfig(burstLimit: 0))
        FSL.error("broke", PlainStructError())
        for _ in 0..<4 { FSL.sendFeedback("hello") }
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["hello", "hello", "hello", "hello"])
    }

    func testTheSeverityFloor() async {
        configure(minSeverity: .warning)
        FSL.debug("d")
        FSL.info("i")
        FSL.warning("w")
        FSL.error("e")
        var messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["w", "e"])
        configure()
        FSL.debug("d")
        FSL.info("i")
        messages = await sent().map(\.message)
        #if DEBUG
        XCTAssertEqual(messages, ["w", "e", "d", "i"], "a debug build lets everything through")
        #else
        XCTAssertEqual(messages, ["w", "e"], "a release build starts at WARNING")
        #endif
    }

    func testNoSummaryWhereTheFloorIsAboveWarning() async {
        configure(minSeverity: .error)
        for _ in 0..<5 { FSL.error("broke", PlainStructError()) }
        client.enteredBackground()
        let entries = await sent()
        XCTAssertEqual(entries.count, 3)
    }

    func testOnlyTheLatestTwoHundredSignaturesAreKeptAndOnesWithACountStay() {
        var limiter = RateLimiter(config: RateLimitConfig(burstLimit: 1000, duplicateLimit: 1), now: clock.now)
        func signature(_ message: String) -> RateLimiter.Signature {
            RateLimiter.Signature(errorType: "E", message: message, screen: nil, actions: [], releaseId: "1", userId: nil)
        }
        func allow(_ message: String) -> Bool {
            clock.advance(1)
            if case .send = limiter.allow(.error, signature: signature(message), place: .init(), at: clock.now) { return true }
            return false
        }
        XCTAssertTrue(allow("counted"))
        XCTAssertFalse(allow("counted"))
        XCTAssertTrue(allow("oldest"))
        for index in 0..<200 { XCTAssertTrue(allow("m\(index)")) }
        XCTAssertFalse(allow("counted"), "a signature with a count is never dropped")
        XCTAssertTrue(allow("oldest"), "evicted, so it is new again")
    }
}
