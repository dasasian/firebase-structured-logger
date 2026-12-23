@testable import FirebaseStructuredLogger
import Foundation
import XCTest

final class ConsentTests: FSLTestCase {
    func testGrantedRecordsAndSends() async {
        configure(.granted)
        FSL.bc.action("pay")
        FSL.warning("slow")
        FSL.sendFeedback("hello")
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["slow", "hello"])
        XCTAssertEqual(entries.map(\.trail), [["action:pay"], ["action:pay"]])
        XCTAssertNil(entries[0].labels["sentLate"])
        XCTAssertNil(entries[0].timestamp)
    }

    func testPendingKeepsEntriesAndSendsFeedbackWithoutTheTrail() async {
        configure(.pending)
        FSL.bc.action("pay")
        FSL.warning("slow")
        FSL.sendFeedback("hello")
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["hello"])
        XCTAssertNil(entries[0].breadcrumbs)
    }

    func testNotGrantedRecordsNothingAndSendsOnlyFeedback() async {
        configure(.notGranted)
        FSL.bc.action("pay")
        FSL.error("broke", PlainStructError())
        FSL.warning("slow")
        FSL.sendFeedback("hello")
        var entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["hello"])
        XCTAssertNil(entries[0].breadcrumbs)

        FSL.setConsent(.granted)
        FSL.warning("after")
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["hello", "after"])
        XCTAssertEqual(entries[1].trail, [])
    }

    func testPendingThenGrantedSendsWhatWaitedInOrderAsSentLate() async {
        configure(.pending)
        FSL.bc.action("pay")
        clock.set(5)
        FSL.warning("first")
        clock.set(6)
        FSL.warning("second")
        clock.set(100)
        FSL.setConsent(.granted)
        FSL.warning("third")
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["first", "second", "third"])
        XCTAssertEqual(entries[0].labels["sentLate"], "true")
        XCTAssertEqual(entries[0].timestamp, "2030-01-01T00:00:05.000Z")
        XCTAssertEqual(entries[0].trail, ["action:pay"])
        XCTAssertNil(entries[2].labels["sentLate"])
    }

    func testPendingThenNotGrantedDeletesWhatWaitedAndTheTrail() async {
        configure(.pending)
        FSL.bc.action("pay")
        FSL.warning("waiting")
        XCTAssertEqual(client.waitingEntryCount, 1)
        FSL.setConsent(.notGranted)
        XCTAssertEqual(client.waitingEntryCount, 0, "deleted at the no, not only left unsent")
        FSL.setConsent(.granted)
        FSL.warning("after")
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["after"])
        XCTAssertEqual(entries[0].trail, [])
    }

    func testGrantedThenPendingKeepsTheTrailAndHoldsEntries() async {
        configure(.granted)
        FSL.bc.action("pay")
        FSL.setConsent(.pending)
        FSL.warning("waits")
        var entries = await sent()
        XCTAssertEqual(entries.map(\.message), [])
        FSL.setConsent(.granted)
        entries = await sent()
        XCTAssertEqual(entries.map(\.trail), [["action:pay"]])
    }

    func testNotGrantedThenPendingRecordsAgain() async {
        configure(.notGranted)
        FSL.setConsent(.pending)
        FSL.bc.action("pay")
        FSL.warning("waits")
        var entries = await sent()
        XCTAssertEqual(entries.count, 0)
        FSL.setConsent(.granted)
        entries = await sent()
        XCTAssertEqual(entries.map(\.trail), [["action:pay"]])
    }

    func testGrantedThenNotGrantedDoesNotCallBackASendThatStartedAndDropsTheNext() async {
        configure(.granted)
        FSL.bc.action("pay")
        outbox.hold()
        FSL.warning("in flight")
        FSL.warning("queued")
        FSL.sendFeedback("queued feedback")
        await outbox.waitUntilStarted(1)
        FSL.setConsent(.notGranted)
        FSL.setConsent(.granted)
        outbox.release()
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["in flight", "queued feedback"])
        XCTAssertEqual(entries[0].trail, ["action:pay"])
        XCTAssertNil(entries[1].breadcrumbs, "written with a trail, and the person has said no since")
    }

    func testFeedbackQueuedWhenConsentGoesBackToPendingIsSentWithoutTheTrail() async {
        configure(.granted)
        FSL.bc.action("pay")
        outbox.hold()
        FSL.warning("in flight")
        FSL.warning("queued")
        FSL.sendFeedback("queued feedback")
        await outbox.waitUntilStarted(1)
        FSL.setConsent(.pending)
        outbox.release()
        var entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["in flight", "queued feedback"])
        XCTAssertNil(entries[1].breadcrumbs)
        FSL.setConsent(.granted)
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["in flight", "queued feedback", "queued"])
        XCTAssertEqual(entries[2].labels["sentLate"], "true")
    }

    func testFeedbackWrittenWhilePendingGoesWithoutTheTrailEvenIfTheYesComesBeforeItsSend() async {
        configure(.pending)
        FSL.bc.action("pay")
        outbox.hold()
        FSL.sendFeedback("in flight")
        FSL.sendFeedback("queued")
        await outbox.waitUntilStarted(1)
        FSL.setConsent(.granted)
        outbox.release()
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["in flight", "queued"])
        XCTAssertNil(entries[1].breadcrumbs)
    }

    func testTheTrailKeptWhilePendingGoesWithFeedbackSentAfterTheYes() async {
        configure(.pending)
        FSL.bc.action("pay")
        FSL.setConsent(.granted)
        FSL.sendFeedback("hello")
        let entries = await sent()
        XCTAssertEqual(entries.map(\.trail), [["action:pay"]])
    }

    func testANoDeletesTheCountsOfRepeats() async {
        configure(.granted)
        for _ in 0..<6 { FSL.error("broke", PlainStructError()) }
        FSL.setConsent(.notGranted)
        FSL.setConsent(.granted)
        client.enteredBackground()
        let entries = await sent()
        XCTAssertFalse(entries.contains { $0.message.hasPrefix("Repeated") })
    }

    func testARepeatCountWaitsWhilePending() async {
        configure(.pending)
        for _ in 0..<5 { FSL.error("broke", PlainStructError()) }
        client.enteredBackground()
        var entries = await sent()
        XCTAssertEqual(entries.count, 0)
        FSL.setConsent(.granted)
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["broke", "broke", "broke", "Repeated 2 more times: broke"])
        XCTAssertEqual(entries.last?.labels["sentLate"], "true")
    }

    func testAtMostFiftyEntriesWaitAndTheOldestGoes() async {
        configure(.pending, limits: RateLimitConfig(burstLimit: 1000))
        for index in 0..<60 {
            clock.advance(1)
            FSL.warning("w\(index)")
        }
        FSL.setConsent(.granted)
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["w10", "fsl dropped 10 entries"] + (11..<60).map { "w\($0)" })
    }

    func testWaitingEntriesHoldAtMostFiftyMegabytes() async {
        configure(.pending)
        for index in 0..<8 {
            clock.advance(1)
            FSL.warning("w\(index)", attachments: ["file": Data(count: 6_900_000)])
        }
        FSL.setConsent(.granted)
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["w1", "fsl dropped 1 entry", "w2", "w3", "w4", "w5", "w6", "w7"])
    }

    func testAnEntryThatWaitedSevenDaysIsDeleted() async {
        configure(.pending)
        FSL.warning("old")
        clock.set(3 * 24 * 3600)
        FSL.warning("newer")
        clock.set(7 * 24 * 3600)
        FSL.setConsent(.granted)
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["newer", "fsl dropped 1 entry"])
    }
}
