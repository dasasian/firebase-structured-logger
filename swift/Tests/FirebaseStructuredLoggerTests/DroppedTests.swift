@testable import FirebaseStructuredLogger
import Foundation
import XCTest

final class DroppedTests: FSLTestCase {
    private var path: String { folder.path(percentEncoded: false) }

    private func files(_ suffix: String = "") -> [String] {
        client.waitForAttachments()
        return ((try? FileManager.default.contentsOfDirectory(atPath: path)) ?? []).filter { $0.hasSuffix(suffix) }.sorted()
    }

    private func minutesPass(_ count: Int) async {
        for _ in 0..<count {
            clock.advance(60)
            client.minutePassed()
            await client.settled()
        }
    }

    private func restart(_ consent: Consent = .granted) async {
        startNewClient()
        configure(consent)
        await client.settled()
    }

    private func sends(of message: String) -> Int {
        (outbox.delivered + outbox.refused).filter { $0.message == message }.count
    }

    private var reports: [LogPayload] { outbox.delivered.filter { $0.message.hasPrefix("fsl dropped") } }

    private func counts(_ payload: LogPayload?) -> [Int] {
        let fields = (payload?.jsonObject["jsonPayload"] as? [String: Any])?["droppedEntries"] as? [String: Any]
        return ["refused", "expired", "noRoom"].compactMap { (fields?[$0] as? NSNumber)?.intValue }
    }

    private func lastAnswer(_ payload: LogPayload?) -> String? {
        (payload?.jsonObject["jsonPayload"] as? [String: Any])?["lastAnswer"] as? String
    }

    func testOneFailingEntryIsSentAtMostFourteenTimesInEightHoursWithGrowingWaits() async {
        configure()
        outbox.works = false
        FSL.warning("stuck")
        await client.settled()
        var minutesOfSends = [0]
        for minute in 1...(8 * 60) {
            let before = outbox.started
            await minutesPass(1)
            if outbox.started > before { minutesOfSends.append(minute) }
        }
        XCTAssertEqual(outbox.started, minutesOfSends.count)
        XCTAssertLessThanOrEqual(outbox.started, 14)
        XCTAssertEqual(minutesOfSends, [0, 1, 3, 7, 15, 31, 63, 123, 183, 243, 303, 363, 423])
    }

    func testAStartAndAConnectionEndTheWaitsAndTheBackgroundDoesNot() async {
        configure()
        client.connectionStartsAs(isOnline: true)
        outbox.works = false
        FSL.warning("one")
        await client.settled()
        await minutesPass(20)
        var before = outbox.started
        client.enteredBackground()
        await client.settled()
        XCTAssertEqual(outbox.started, before, "the background ends no wait")
        client.enteredForeground()

        client.connectionChanged(isOnline: false)
        outbox.works = true
        client.connectionChanged(isOnline: true)
        await client.settled()
        XCTAssertEqual(outbox.messages, ["one"])

        outbox.works = false
        FSL.warning("two")
        await client.settled()
        await minutesPass(20)
        outbox.works = true
        before = outbox.started
        await restart()
        XCTAssertEqual(outbox.started, before + 1)
        XCTAssertEqual(outbox.messages, ["one", "two"])
    }

    func testAnEntryNotYetDueIsPassedOver() async {
        configure()
        outbox.works = false
        FSL.warning("old")
        await client.settled()
        await minutesPass(8)
        FSL.warning("new")
        await client.settled()
        let before = sends(of: "old")
        await minutesPass(2)
        XCTAssertEqual(sends(of: "old"), before)
        XCTAssertGreaterThan(sends(of: "new"), 1)
    }

    func testADateSetBackFreezesNothing() async {
        configure()
        outbox.works = false
        FSL.warning("stuck")
        await client.settled()
        await minutesPass(3)
        outbox.works = true
        clock.changeThePhonesDate(by: -24 * 3600)
        await minutesPass(1)
        XCTAssertEqual(outbox.messages, ["stuck"])
    }

    func testARefusedEntryIsSentOnceAndReportedAfterTheNextSuccess() async {
        configure()
        FSL.setUser("user-1", labels: ["plan": "pro"])
        FSL.bc.action("tap")
        outbox.fail("bad", with: FSL.EntryRefused(String(repeating: "x", count: 500)))
        FSL.warning("bad", labels: ["orderId": "secret-order"])
        await client.settled()
        await minutesPass(3)
        XCTAssertEqual(sends(of: "bad"), 1)
        XCTAssertEqual(files(".entry"), [])
        XCTAssertEqual(outbox.delivered.count, 0, "nothing is reported before a send succeeds")

        FSL.warning("good")
        await client.settled()
        XCTAssertEqual(outbox.messages, ["good", "fsl dropped 1 entry"])
        let report = reports.first
        XCTAssertEqual(report?.severity, .warning)
        XCTAssertEqual(counts(report), [1, 0, 0])
        XCTAssertEqual(lastAnswer(report), String(repeating: "x", count: 100))
        XCTAssertEqual(report?.labels["userId"], "user-1")
        XCTAssertEqual(report?.labels["plan"], "pro")
        XCTAssertNotNil(report?.labels["clientEntryId"])
        XCTAssertNil(report?.labels["orderId"])
        XCTAssertNil(report?.labels["sentLate"])
        XCTAssertNil(report?.breadcrumbs)
        XCTAssertNil(report?.timestamp)
        XCTAssertEqual(files(), [])

        FSL.warning("later")
        await client.settled()
        XCTAssertEqual(reports.count, 1)
        XCTAssertEqual(outbox.delivered.last?.trail, ["action:tap"], "the report made no step")
    }

    func testACallablesInvalidArgumentIsARefusalAndItsOtherErrorsAreNot() async {
        configure()
        outbox.fail("invalid", with: NSError(domain: "com.firebase.functions", code: 3, userInfo: [NSLocalizedDescriptionKey: "jo@example.com"]))
        outbox.fail("internal", with: NSError(domain: "com.firebase.functions", code: 13))
        FSL.warning("invalid")
        FSL.warning("internal")
        await client.settled()
        XCTAssertEqual(files(".entry").count, 1, "only the internal one waits")
        FSL.warning("good")
        await client.settled()
        XCTAssertEqual(lastAnswer(reports.first), "com.firebase.functions 3")
        XCTAssertEqual(counts(reports.first), [1, 0, 0])
    }

    func testA400DropsTheEntryAndA503DoesNot() async throws {
        for (status, waits) in [(400, 0), (401, 1), (403, 1), (404, 1), (503, 1)] {
            try? FileManager.default.removeItem(at: folder)
            startNewClient()
            let server = try LocalServer(answer: .status(status))
            defer { server.stop() }
            FSL.configure(
                appId: "example-app", releaseId: "1.0.0", consent: .granted, logFunction: FSL.httpsLogFunction(server.url)
            )
            FSL.warning("entry")
            await client.settled()
            XCTAssertEqual(files(".entry").count, waits, "\(status)")
            XCTAssertEqual(server.requests.count, 1, "\(status)")
        }
    }

    func testA413GoesOnceMoreWithoutTheFiles() async throws {
        configure()
        outbox.refusal = "files"
        FSL.sendFeedback("look", attachments: ["b": Data([1]), "a": Data([2])])
        await client.settled()
        XCTAssertEqual(outbox.started, 2)
        XCTAssertEqual(outbox.delivered.map(\.attachments), [[:]])
        XCTAssertEqual(outbox.delivered.first?.labels["attachmentsFailed"], "a,b")
        XCTAssertEqual(outbox.delivered.first?.labels["clientEntryId"], outbox.refused.first?.labels["clientEntryId"])
        XCTAssertEqual(files(), [])
    }

    func testA413ThenNoNetworkWaitsWithoutTheFiles() async {
        configure()
        outbox.refusal = "files"
        outbox.works = false
        FSL.sendFeedback("look", attachments: ["shot": Data([1])])
        await client.settled()
        XCTAssertEqual(files(".feedback").count, 1)
        XCTAssertEqual(files(".files"), [])
        outbox.refusal = nil
        outbox.works = true
        await restart()
        XCTAssertEqual(outbox.delivered.first?.labels["attachmentsFailed"], "shot")
        XCTAssertEqual(outbox.delivered.first?.attachments, [:])
    }

    func testTooLargeWithNoFilesOrRefusedAgainIsDropped() async {
        configure()
        outbox.fail("bare", with: FSL.EntryRefused("413", tooLarge: true))
        FSL.warning("bare")
        await client.settled()
        XCTAssertEqual(sends(of: "bare"), 1)

        outbox.fail("look", with: FSL.EntryRefused("413", tooLarge: true))
        FSL.sendFeedback("look", attachments: ["shot": Data([1])])
        await client.settled()
        XCTAssertEqual(sends(of: "look"), 2)
        XCTAssertEqual(files(), ["dropped.json"])
        FSL.warning("good")
        await client.settled()
        XCTAssertEqual(counts(reports.first), [2, 0, 0])
        XCTAssertEqual(reports.first?.message, "fsl dropped 2 entries")
    }

    func testAnExpiredEntryIsCountedAtTheNextStartWithTheAnswerItGot() async {
        configure()
        outbox.fail("ancient", with: URLError(.notConnectedToInternet))
        FSL.warning("ancient")
        await client.settled()
        clock.advance(8 * 24 * 3600)
        startNewClient()
        configure()
        FSL.warning("good")
        await client.settled()
        XCTAssertEqual(counts(reports.first), [0, 1, 0])
        XCTAssertEqual(lastAnswer(reports.first), "URLError.notConnectedToInternet")
        XCTAssertEqual(sends(of: "ancient"), 1)
    }

    func testTheOldestOfAFullListIsCounted() async {
        configure(.pending, limits: RateLimitConfig(burstLimit: 1000))
        for index in 0..<52 {
            clock.advance(1)
            FSL.warning("w\(index)")
        }
        FSL.setConsent(.granted)
        await client.settled()
        XCTAssertEqual(counts(reports.first), [0, 0, 2])
    }

    func testAReportThatFailsIsKeptAndOneThatIsRefusedIsNot() async {
        configure()
        outbox.fail("bad", with: FSL.EntryRefused("400"))
        outbox.fail("fsl dropped 1 entry", with: URLError(.timedOut))
        FSL.warning("bad")
        FSL.warning("good")
        await client.settled()
        await minutesPass(3)
        XCTAssertEqual(sends(of: "fsl dropped 1 entry"), 1)
        XCTAssertEqual(files(".entry"), [], "the report does not wait")
        await restart()
        outbox.fail("fsl dropped 1 entry", with: nil)
        FSL.warning("again")
        await client.settled()
        XCTAssertEqual(counts(reports.first), [1, 0, 0])

        outbox.fail("fsl dropped 1 entry", with: FSL.EntryRefused("400"))
        FSL.warning("bad")
        FSL.warning("then")
        await client.settled()
        XCTAssertEqual(sends(of: "fsl dropped 1 entry"), 3)
        XCTAssertEqual(files(), [])
    }

    func testTheReportSpendsNoBudgetAndObeysTheFloor() async {
        configure(limits: RateLimitConfig(burstLimit: 2, reservedForErrors: 0))
        outbox.fail("bad", with: FSL.EntryRefused("400"))
        FSL.warning("bad")
        FSL.warning("good")
        await client.settled()
        XCTAssertEqual(outbox.messages, ["good", "fsl dropped 1 entry"])

        client.resetSession()
        configure(minSeverity: .error)
        outbox.fail("worse", with: FSL.EntryRefused("400"))
        FSL.error("worse")
        FSL.error("fine")
        await client.settled()
        XCTAssertEqual(reports.count, 1)
        XCTAssertEqual(files(), [])
    }

    func testWhilePendingTheCountsAreKeptAndNoReportGoes() async {
        configure(.pending)
        outbox.fail("bad", with: FSL.EntryRefused("400"))
        FSL.sendFeedback("bad")
        FSL.sendFeedback("good")
        await client.settled()
        XCTAssertEqual(outbox.messages, ["good"])
        XCTAssertEqual(files(), ["dropped.json"])
        await restart(.pending)
        FSL.setConsent(.granted)
        FSL.warning("later")
        await client.settled()
        XCTAssertEqual(outbox.messages, ["good", "later", "fsl dropped 1 entry"])
    }

    func testANoDeletesTheCountsAndCountsNothing() async {
        configure()
        outbox.fail("bad", with: FSL.EntryRefused("400"))
        FSL.warning("bad")
        await client.settled()
        FSL.setConsent(.notGranted)
        XCTAssertEqual(files(), [])
        FSL.sendFeedback("bad")
        FSL.sendFeedback("good")
        await client.settled()
        XCTAssertEqual(files(), [])
        FSL.setConsent(.granted)
        FSL.warning("later")
        await client.settled()
        XCTAssertEqual(outbox.messages, ["good", "later"])
    }

    func testAnEntryDroppedWhileItIsSentIsCountedOnlyIfItFails() async {
        configure(limits: RateLimitConfig(burstLimit: 1000))
        outbox.hold()
        for index in 0..<51 {
            clock.advance(1)
            FSL.warning("w\(index)")
        }
        await outbox.waitUntilStarted(1)
        outbox.release()
        await client.settled()
        XCTAssertEqual(outbox.delivered.count, 51)
        XCTAssertEqual(reports.count, 0)
    }

    func testResetSessionClearsTheCounts() async {
        configure()
        outbox.fail("bad", with: FSL.EntryRefused("400"))
        FSL.warning("bad")
        await client.settled()
        client.resetSession()
        FSL.warning("good")
        await client.settled()
        XCTAssertEqual(outbox.messages, ["good"])
        XCTAssertEqual(files(), [])
    }

    func testAnEntrySavedWithNoWaitIsDueAtOnce() async throws {
        configure()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let written = clock.now.millisecondsSince1970
        try Data(#"{"payload": {"message": "from before", "severity": "WARNING"}, "attachmentNames": []}"#.utf8)
            .write(to: folder.appending(path: "1_\(written)_OLD.entry"))
        await restart()
        XCTAssertEqual(outbox.messages, ["from before"])
    }
}
