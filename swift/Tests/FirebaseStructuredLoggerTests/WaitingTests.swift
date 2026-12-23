@testable import FirebaseStructuredLogger
import Foundation
import XCTest

final class WaitingTests: FSLTestCase {
    private var path: String { folder.path(percentEncoded: false) }

    private func files(_ suffix: String = "") -> [String] {
        client.waitForAttachments()
        return ((try? FileManager.default.contentsOfDirectory(atPath: path)) ?? []).filter { $0.hasSuffix(suffix) }.sorted()
    }

    private func text(of file: String) throws -> String {
        try String(contentsOf: folder.appending(path: file), encoding: .utf8)
    }

    private func put(_ text: String, in file: String) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(text.utf8).write(to: folder.appending(path: file))
    }

    private func setPermissions(_ permissions: Int, of file: String = "") throws {
        let url = file.isEmpty ? folder : folder.appending(path: file)
        try FileManager.default.setAttributes([.posixPermissions: permissions], ofItemAtPath: url.path(percentEncoded: false))
    }

    private func restart(_ consent: Consent = .granted) {
        startNewClient()
        configure(consent)
    }

    private func aMinutePasses() async {
        clock.advance(60)
        client.minutePassed()
        await client.settled()
    }

    private func written(secondsAgo: Double = 0) -> Int64 {
        clock.now.addingTimeInterval(-secondsAgo).millisecondsSince1970
    }

    func testAnEntryIsOnDiskBeforeItsSendIsOverAndGoneWhenItSucceeded() async throws {
        configure()
        outbox.hold()
        FSL.warning("saved first")
        XCTAssertEqual(files(".entry").count, 1, "on disk when the call returns")
        XCTAssertTrue(try text(of: files()[0]).contains("saved first"))
        await outbox.waitUntilStarted(1)
        XCTAssertEqual(files().count, 1, "still there while it is being sent")
        outbox.release()
        _ = await sent()
        XCTAssertEqual(files(), [])
    }

    func testAnEntryThatCouldNotBeSentStaysUntilASendSucceeds() async {
        configure()
        outbox.works = false
        FSL.warning("waits", attachments: ["shot": Data([1, 2, 3])])
        _ = await sent()
        XCTAssertEqual(files(".entry").count, 1)
        XCTAssertEqual(files(".files").count, 1)
        await aMinutePasses()
        XCTAssertEqual(files().count, 2)
        outbox.works = true
        await aMinutePasses()
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, ["waits"])
        XCTAssertEqual(outbox.delivered[0].attachments, ["shot": Data([1, 2, 3])])
        XCTAssertEqual(files(), [])
    }

    func testARestartSendsWhatIsOnTheDiskAndNotWhatWasInMemory() async throws {
        configure()
        outbox.works = false
        FSL.setUser("user-1")
        FSL.bc.action("pay")
        FSL.error("as written", PlainStructError(), context: ["total": 3], attachments: ["shot": Data([9])])
        _ = await sent()
        let file = files(".entry")[0]
        try put(try text(of: file).replacingOccurrences(of: "as written", with: "as on disk"), in: file)

        outbox.works = true
        clock.advance(3600)
        restart()
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["as on disk"])
        XCTAssertEqual(entries[0].labels["sentLate"], "true")
        XCTAssertEqual(entries[0].labels["userId"], "user-1")
        XCTAssertEqual(entries[0].labels["clientEntryId"], outbox.refused[0].labels["clientEntryId"])
        XCTAssertEqual(entries[0].timestamp, "2030-01-01T00:00:00.000Z")
        XCTAssertEqual(entries[0].trail, ["action:pay"])
        XCTAssertEqual(entries[0].context["total"] as? Int64, 3)
        XCTAssertEqual(entries[0].error?.name, "PlainStructError")
        XCTAssertEqual(entries[0].error?.stack, outbox.refused[0].error?.stack)
        XCTAssertEqual(entries[0].error?.nativeStack, outbox.refused[0].error?.nativeStack)
        XCTAssertEqual(entries[0].attachments, ["shot": Data([9])])
        XCTAssertEqual(files(), [])
    }

    func testAPassStopsAtTheFirstThatFails() async {
        configure()
        outbox.works = false
        for index in 0..<10 { FSL.warning("w\(index)") }
        _ = await sent()
        XCTAssertEqual(outbox.started, 10)
        for minute in 1...3 {
            await aMinutePasses()
            XCTAssertEqual(outbox.started, 10 + minute, "one try a minute")
        }
    }

    func testAnEntryThatIsAlwaysRefusedDoesNotHoldUpTheOthers() async {
        outbox.alwaysRefuse("never accepted")
        configure()
        outbox.works = false
        FSL.warning("never accepted")
        FSL.warning("second")
        FSL.warning("third")
        _ = await sent()
        outbox.works = true
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, [])
        restart()
        _ = await sent()
        XCTAssertEqual(outbox.messages, ["second", "third"], "its place at the back is kept over a restart")
        XCTAssertEqual(files(".entry").count, 1)
    }

    func testWaitingEntriesGoWhenTheConnectionComesBackAndOnTheWayToTheBackground() async {
        configure()
        client.connectionStartsAs(isOnline: false)
        outbox.works = false
        FSL.warning("first")
        _ = await sent()
        outbox.works = true
        client.connectionChanged(isOnline: true)
        var entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["first"])

        outbox.works = false
        FSL.warning("second")
        _ = await sent()
        outbox.works = true
        clock.advance(60)
        client.enteredBackground()
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["first", "second"])
    }

    func testTheMinuteTimerSendsNothingInTheBackground() async {
        configure()
        client.enteredBackground()
        outbox.works = false
        FSL.warning("waits")
        _ = await sent()
        outbox.works = true
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, [])
        client.enteredForeground()
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, ["waits"])
    }

    func testAPassAndAFirstSendNeverSendOneEntryTwice() async {
        configure()
        outbox.works = false
        FSL.warning("old")
        _ = await sent()
        outbox.works = true
        outbox.hold()
        FSL.warning("in flight")
        await outbox.waitUntilStarted(2)
        clock.advance(60)
        client.minutePassed()
        FSL.warning("queued behind the pass")
        client.minutePassed()
        outbox.release()
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, ["in flight", "old", "queued behind the pass"])
        XCTAssertEqual(outbox.started, 4)
    }

    func testASecondConfigureSendsWhatWaitsThroughItsLogFunctionAsWritten() async {
        configure()
        FSL.setUser("user-1", labels: ["plan": "pro"])
        outbox.works = false
        FSL.warning("waits")
        _ = await sent()
        FSL.clearUser()
        let other = Outbox()
        FSL.configure(appId: "other-app", releaseId: "2.0.0", consent: .granted) { try await other.send($0) }
        await client.settled()
        XCTAssertEqual(other.messages, ["waits"])
        XCTAssertEqual(other.delivered[0].labels["appId"], "example-app")
        XCTAssertEqual(other.delivered[0].labels["releaseId"], "1.0.0")
        XCTAssertEqual(other.delivered[0].labels["userId"], "user-1")
        XCTAssertEqual(other.delivered[0].labels["plan"], "pro")
        XCTAssertEqual(files(), [])
    }

    func testANoDeletesFromTheDiskAndTakesTheTrailFromWaitingFeedback() async throws {
        configure()
        outbox.works = false
        FSL.bc.action("secret_step")
        FSL.warning("waiting warning", attachments: ["shot": Data([1])])
        FSL.sendFeedback("waiting feedback", attachments: ["shot": Data([2])])
        _ = await sent()
        XCTAssertEqual(files().count, 4)

        startNewClient()
        configure(.notGranted)
        _ = await sent()
        XCTAssertEqual(files(".entry"), [])
        XCTAssertEqual(files(".files").count, 1)
        XCTAssertFalse(try text(of: files(".feedback")[0]).contains("secret_step"), "gone from the disk, not only left out of the send")

        outbox.works = true
        restart()
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["waiting feedback"])
        XCTAssertNil(entries[0].breadcrumbs)
        XCTAssertEqual(entries[0].attachments, ["shot": Data([2])])
    }

    func testWhilePendingEntriesStayOnDiskOverARestartAndFeedbackGoes() async {
        configure(.pending)
        FSL.bc.action("pay")
        outbox.works = false
        FSL.warning("waiting warning")
        FSL.sendFeedback("waiting feedback")
        _ = await sent()
        outbox.works = true
        restart(.pending)
        var entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["waiting feedback"])
        XCTAssertEqual(files(".entry").count, 1)
        FSL.setConsent(.granted)
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["waiting feedback", "waiting warning"])
        XCTAssertEqual(entries[1].trail, ["action:pay"])
    }

    func testAnEntryBeingSentWhenThePersonSaysNoIsNotSavedAgain() async {
        configure()
        outbox.works = false
        FSL.warning("waits")
        _ = await sent()
        outbox.hold()
        clock.advance(60)
        client.minutePassed()
        await outbox.waitUntilStarted(2)
        FSL.setConsent(.notGranted)
        XCTAssertEqual(files(), [])
        outbox.release()
        _ = await sent()
        XCTAssertEqual(files(), [])
        outbox.works = true
        FSL.setConsent(.granted)
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, [])
    }

    func testDamagedAndUnknownFilesAreDeletedAndLoggingGoesOn() async throws {
        try put("{\"payload\":{\"mess", in: "1_\(written())_HALF.entry")
        try put("", in: "2_\(written())_EMPTY.feedback")
        try put("{\"payload\":{\"severity\":\"WARNING\"}}", in: "3_\(written())_NOMESSAGE.entry")
        try put("junk", in: ".dat.nosync1234.abc")
        try put("junk", in: "notes.txt")
        try put("junk", in: "ORPHAN.files")
        configure()
        FSL.warning("goes on")
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["goes on"])
        XCTAssertEqual(files(), [])
    }

    func testAnEntryWhoseAttachmentsAreDamagedOrWereNeverWrittenIsSentAndNamesThem() async throws {
        configure(.pending)
        FSL.warning("damaged", attachments: ["b": Data([1]), "a": Data([2])])
        FSL.warning("never written", attachments: ["c": Data([3])])
        let attached = files(".files")
        XCTAssertEqual(attached.count, 2)
        for entry in files(".entry") {
            let id = entry.split(separator: "_")[2].split(separator: ".")[0]
            if try text(of: entry).contains("damaged") {
                try put("not a property list", in: "\(id).files")
            } else {
                try FileManager.default.removeItem(at: folder.appending(path: "\(id).files"))
            }
        }
        restart()
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["damaged", "never written"])
        XCTAssertEqual(entries.map { $0.labels["attachmentsFailed"] }, ["a,b", "c"])
        XCTAssertEqual(files(), [])
    }

    func testAnEntryOfAnOlderOrNewerFormatIsStillSent() async throws {
        try put(
            """
            {"format": 9, "payload": {"message": "from another version", "severity": "WARNING",
              "labels": {"clientEntryId": "OLD", "releaseId": "0.9.0"}, "newField": [1],
              "jsonPayload": {"newThing": true, "breadcrumbs": [
                {"timestamp": 1, "type": "telepathy", "name": "x"}, {"timestamp": 2, "type": "action", "name": "kept"}]}}}
            """,
            in: "1_\(written())_OLD.entry"
        )
        configure()
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["from another version"])
        XCTAssertEqual(entries[0].labels, ["clientEntryId": "OLD", "releaseId": "0.9.0", "sentLate": "true"])
        XCTAssertEqual(entries[0].trail, ["action:kept"])
    }

    func testAFolderThatCannotBeMadeChangesNothingButTheRestart() async throws {
        try Data().write(to: folder.deletingLastPathComponent().appending(path: folder.lastPathComponent))
        configure()
        outbox.works = false
        FSL.warning("waits in memory", attachments: ["shot": Data([1])])
        _ = await sent()
        outbox.works = true
        FSL.warning("goes at once")
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, ["goes at once", "waits in memory"])
        XCTAssertEqual(outbox.delivered[1].attachments, ["shot": Data([1])])
        XCTAssertEqual(outbox.delivered[1].labels["sentLate"], "true")
    }

    func testAFolderThatCannotBeWrittenKeepsNewEntriesInMemoryAndSendsAnOldOneOnce() async throws {
        configure()
        outbox.works = false
        FSL.warning("on disk")
        _ = await sent()
        try setPermissions(0o500)
        FSL.warning("in memory")
        _ = await sent()
        outbox.works = true
        await aMinutePasses()
        await aMinutePasses()
        XCTAssertEqual(outbox.messages.sorted(), ["in memory", "on disk"])
        XCTAssertEqual(files(".entry").count, 1, "could not be deleted")
    }

    func testAFileThatCannotBeReadYetIsKeptAndSentWhenItCan() async throws {
        configure()
        outbox.works = false
        FSL.warning("locked away")
        _ = await sent()
        let file = files()[0]
        try setPermissions(0o000, of: file)
        outbox.works = true
        restart()
        FSL.warning("new")
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, ["new"])
        XCTAssertEqual(files().count, 1)
        try setPermissions(0o644, of: file)
        await aMinutePasses()
        XCTAssertEqual(outbox.messages, ["new", "locked away"])
    }

    func testTheFolderIsLeftOutOfBackups() async throws {
        configure(.pending)
        FSL.warning("waits")
        let values = try folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
    }

    func testTheLimitsHoldOnTheDisk() async {
        configure(.pending, limits: RateLimitConfig(burstLimit: 1000))
        for index in 0..<60 {
            clock.advance(1)
            FSL.warning("w\(index)", attachments: ["shot": Data([1])])
        }
        XCTAssertEqual(files(".entry").count, 50)
        XCTAssertEqual(files(".files").count, 50)
        clock.advance(7 * 24 * 3600)
        startNewClient()
        configure(.pending)
        XCTAssertEqual(files(), ["dropped.json"], "deleted at the next start, not sent, and counted")
    }

    func testAttachmentsOverTheLimitOfTheWholeListGoWithTheFirstSendAndAreNotSaved() async {
        configure(maxAttachmentBytes: 60_000_000)
        outbox.works = false
        FSL.warning("huge", attachments: ["film": Data(count: 51_000_000)])
        _ = await sent()
        XCTAssertEqual(outbox.refused[0].attachments["film"]?.count, 51_000_000)
        XCTAssertEqual(files(".files"), [])
        outbox.works = true
        await aMinutePasses()
        XCTAssertEqual(outbox.delivered.first?.labels["attachmentsFailed"], "film")
    }

    func testResetSessionDeletesTheFiles() async {
        configure(.pending)
        FSL.warning("waits", attachments: ["shot": Data([1])])
        client.resetSession()
        XCTAssertEqual(files(), [])
        XCTAssertEqual(client.waitingEntryCount, 0)
    }
}
