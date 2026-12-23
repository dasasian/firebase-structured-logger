@testable import FirebaseStructuredLogger
import Foundation
import os
import XCTest

/// What an app's function for the files of a crash report was asked, and where it can be made to
/// wait, as a slow one or one that never returns does.
private final class Asked: Sendable {
    private struct State {
        var reports: [LogPayload] = []
        var onTheMainThread = false
        var holds = false
    }

    private let state = OSAllocatedUnfairLock(initialState: State())
    private let released = DispatchSemaphore(value: 0)

    var reports: [LogPayload] { state.withLock { $0.reports } }
    var onTheMainThread: Bool { state.withLock { $0.onTheMainThread } }

    func hold() { state.withLock { $0.holds = true } }

    func release() {
        state.withLock { $0.holds = false }
        released.signal()
    }

    func ask(_ report: LogPayload) {
        let waits = state.withLock { state in
            state.reports.append(report)
            state.onTheMainThread = state.onTheMainThread || Thread.isMainThread
            return state.holds
        }
        if waits { released.wait() }
    }

    func waitUntilAsked(_ count: Int = 1) async {
        while reports.count < count { await Task.yield() }
    }
}

private let logText = Data("the log of the run".utf8)

final class CrashFilesTests: FSLTestCase {
    private var asked = Asked()
    private var launched: [(FSLClient, Asked)] = []
    private var runsFolder: URL { URL(filePath: "\(folder.path(percentEncoded: false).dropLast())-runs", directoryHint: .isDirectory) }

    override func setUp() {
        super.setUp()
        asked = Asked()
        launched = []
    }

    override func tearDown() async throws {
        for (client, asked) in launched {
            asked.release()
            client.waitForCrashFiles()
            await client.settled()
        }
        try await super.tearDown()
    }

    private func launch(pid: Int32, consent: Consent = .granted, maxAttachmentBytes: Int = 7_000_000) {
        client = FSLClient(
            now: { [clock] in clock.now }, elapsed: { [clock] in clock.elapsed }, environment: [:], folder: folder,
            run: FSLClient.Run(processId: pid, appVersion: "1.0", appBuild: "1", appBinary: "App"),
            startListening: { _ in }
        )
        FSLClient.replaceShared(with: client)
        asked = Asked()
        launched.append((client, asked))
        configure(consent, maxAttachmentBytes: maxAttachmentBytes, releaseId: "release-1.0")
    }

    private func enable(_ files: [String: Data] = ["log": logText]) {
        FSL.enableCrashReports(attachments: { [asked] report in
            asked.ask(report)
            return files
        })
    }

    private func aRunThatCrashed(pid: Int32 = 100) {
        launch(pid: pid)
        FSL.enableCrashReports()
        FSL.bc.action("pay")
    }

    private func deliver(_ reports: CrashReport...) async -> [LogPayload] {
        client.receive(reports)
        return await sentWithItsFiles()
    }

    private func sentWithItsFiles() async -> [LogPayload] {
        client.waitForCrashFiles()
        return await sent()
    }

    private func crashes(_ entries: [LogPayload]) -> [LogPayload] {
        entries.filter { $0.message == "The app crashed" }
    }

    private func filesOnDisk() -> [String] {
        client.waitForAttachments()
        return ((try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []).sorted()
    }

    func testAFileIsFoundByALabelOfTheRunThatCrashedWithALaunchInBetween() async {
        launch(pid: 100)
        FSL.setLabels(["logFile": "monday.txt"])
        FSL.enableCrashReports()
        FSL.bc.action("pay")
        launch(pid: 101)
        FSL.setLabels(["logFile": "tuesday.txt"])
        FSL.enableCrashReports()
        launch(pid: 102)
        FSL.setLabels(["logFile": "wednesday.txt"])
        let logs = ["monday.txt": Data("monday".utf8), "tuesday.txt": Data("tuesday".utf8)]
        FSL.enableCrashReports(attachments: { [asked] report in
            asked.ask(report)
            return ["log": report.labels["logFile"].flatMap { logs[$0] } ?? Data()]
        })
        let entries = await deliver(crash(pid: 100, end: clock.now))

        XCTAssertEqual(entries.map(\.attachments), [["log": Data("monday".utf8)]])
        XCTAssertEqual(entries[0].trail, ["action:pay"])
        XCTAssertEqual(asked.reports.count, 1)
        var asSent = entries[0].jsonObject
        asSent["attachments"] = nil
        XCTAssertEqual(asked.reports[0].jsonObject as NSDictionary, asSent as NSDictionary)
        XCTAssertFalse(asked.onTheMainThread)
    }

    func testAFreezeIsAskedForTooAndEachReportOnceOldestFirst() async {
        aRunThatCrashed()
        launch(pid: 101)
        enable()
        let older = clock.now, newer = clock.now.addingTimeInterval(1)
        let entries = await deliver(crash(end: newer), freeze(end: older))
        XCTAssertEqual(asked.reports.map(\.message), ["The app froze for 6.2 s", "The app crashed"])
        XCTAssertEqual(entries.map(\.message), ["The app froze for 6.2 s", "The app crashed"])
        XCTAssertEqual(entries.map(\.attachments), [["log": logText], ["log": logText]])
        let again = await deliver(crash(end: newer), freeze(end: older))
        XCTAssertEqual(again.count, 2)
        XCTAssertEqual(asked.reports.count, 2)
    }

    func testTheFunctionRunsOutsideTheLockAndMayCallFSL() async {
        aRunThatCrashed()
        launch(pid: 101)
        FSL.enableCrashReports(attachments: { _ in
            FSL.setLabels(["asked": "true"])
            FSL.warning("while reading the log")
            _ = FSL.currentPlaceLabels()
            FSL.bc.state("log_read")
            return ["log": logText]
        })
        let entries = await deliver(crash(end: clock.now))
        XCTAssertEqual(Set(entries.map(\.message)), ["The app crashed", "while reading the log"])
        XCTAssertEqual(crashes(entries).map(\.attachments), [["log": logText]])
    }

    func testTheReportIsOnDiskAndRememberedBeforeTheFunctionRuns() async {
        aRunThatCrashed()
        launch(pid: 101)
        asked.hold()
        enable()
        client.receive([crash(end: clock.now)])
        await asked.waitUntilAsked()
        XCTAssertEqual(filesOnDisk().filter { $0.hasSuffix(".entry") }.count, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: runsFolder.appending(path: "delivered.json").path(percentEncoded: false)))
        client.minutePassed()
        let early = await sent()
        XCTAssertEqual(early.count, 0, "not while the function runs")
        asked.release()
        let entries = await sentWithItsFiles()
        XCTAssertEqual(entries.map(\.attachments), [["log": logText]])
        XCTAssertEqual(client.waitingEntryCount, 0)
        XCTAssertEqual(filesOnDisk(), [])
    }

    func testAnEmptyResultLeavesTheReportAsItIsWithoutAFunction() async throws {
        aRunThatCrashed()
        launch(pid: 101)
        FSL.enableCrashReports()
        let without = await deliver(crash(end: clock.now))
        enable([:])
        let with = await deliver(crash(end: clock.now.addingTimeInterval(1)))
        XCTAssertEqual(asked.reports.count, 1)
        XCTAssertEqual(with.count, 2)
        var first = with[0], second = with[1]
        first.labels["clientEntryId"] = nil
        second.labels["clientEntryId"] = nil
        XCTAssertEqual(without.count, 1)
        XCTAssertEqual(first.jsonObject as NSDictionary, second.jsonObject as NSDictionary)
    }

    func testAFileOverTheLimitIsNamedAndASmallerOneStillGoes() async {
        aRunThatCrashed()
        launch(pid: 101, maxAttachmentBytes: 10)
        enable(["large": Data(count: 11), "small": Data(count: 3)])
        let entries = await deliver(crash(end: clock.now))
        XCTAssertEqual(entries[0].attachments, ["small": Data(count: 3)])
        XCTAssertEqual(entries[0].labels["attachmentsFailed"], "large")
    }

    func testAFileWaitsOnDiskWithItsReportWhenTheSendFails() async {
        aRunThatCrashed()
        launch(pid: 101)
        outbox.works = false
        enable()
        _ = await deliver(crash(end: clock.now))
        XCTAssertEqual(filesOnDisk().filter { $0.hasSuffix(".files") }.count, 1)
        outbox.works = true
        launch(pid: 102)
        let entries = await sent()
        XCTAssertEqual(entries.map(\.attachments), [["log": logText]])
        XCTAssertNil(entries[0].labels["attachmentsFailed"])
    }

    func testAfterANoTheFunctionIsNeverAsked() async {
        aRunThatCrashed()
        launch(pid: 101, consent: .notGranted)
        enable()
        _ = await deliver(crash(end: clock.now))
        XCTAssertEqual(asked.reports.count, 0)
        XCTAssertEqual(client.waitingEntryCount, 0)
    }

    func testWhileConsentIsPendingTheFilesWaitOnThePhoneWithTheirReport() async {
        aRunThatCrashed()
        launch(pid: 101, consent: .pending)
        enable()
        var entries = await deliver(crash(end: clock.now))
        XCTAssertEqual(entries.count, 0)
        XCTAssertEqual(asked.reports.count, 1)
        XCTAssertEqual(filesOnDisk().filter { $0.hasSuffix(".files") }.count, 1)
        FSL.setConsent(.granted)
        entries = await sent()
        XCTAssertEqual(entries.map(\.attachments), [["log": logText]])
    }

    func testANoDeletesAWaitingReportWithItsFiles() async {
        aRunThatCrashed()
        launch(pid: 101, consent: .pending)
        enable()
        _ = await deliver(crash(end: clock.now))
        FSL.setConsent(.notGranted)
        XCTAssertEqual(client.waitingEntryCount, 0)
        XCTAssertEqual(filesOnDisk(), [])
    }

    func testANoWhileTheFunctionRunsKeepsNothing() async {
        aRunThatCrashed()
        launch(pid: 101)
        asked.hold()
        enable()
        client.receive([crash(end: clock.now), crash(end: clock.now.addingTimeInterval(1))])
        await asked.waitUntilAsked()
        FSL.setConsent(.notGranted)
        FSL.setConsent(.granted)
        asked.release()
        let entries = await sentWithItsFiles()
        XCTAssertEqual(entries.count, 0)
        XCTAssertEqual(asked.reports.count, 1)
        XCTAssertEqual(filesOnDisk(), [])
    }

    func testAFunctionThatNeverReturnsHoldsItsReportAndThoseBehindItForAMinute() async {
        aRunThatCrashed()
        launch(pid: 101)
        asked.hold()
        enable()
        client.receive([crash(end: clock.now), crash(end: clock.now.addingTimeInterval(1))])
        await asked.waitUntilAsked()
        clock.advance(59)
        client.minutePassed()
        var entries = await sent()
        XCTAssertEqual(entries.count, 0)
        clock.advance(1)
        client.minutePassed()
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["The app crashed", "The app crashed"])
        XCTAssertEqual(entries.map(\.attachments), [[:], [:]])
        XCTAssertNil(entries[0].labels["attachmentsFailed"])

        client.receive([crash(end: clock.now)])
        entries = await sent()
        XCTAssertEqual(entries.count, 3, "a later report is not held behind a function that is stuck")

        asked.release()
        entries = await sentWithItsFiles()
        XCTAssertEqual(entries.count, 3)
        XCTAssertEqual(asked.reports.count, 1)
        XCTAssertEqual(filesOnDisk(), [])
    }

    func testAfterAFunctionThatDiedWithTheAppTheReportGoesWithoutFilesAndIsNotAskedForAgain() async {
        aRunThatCrashed()
        launch(pid: 101)
        asked.hold()
        enable()
        let report = crash(end: clock.now)
        client.receive([report])
        await asked.waitUntilAsked()

        launch(pid: 102)
        enable()
        let entries = await deliver(report)
        XCTAssertEqual(entries.map(\.message), ["The app crashed"])
        XCTAssertEqual(entries[0].attachments, [:])
        XCTAssertNil(entries[0].labels["attachmentsFailed"])
        XCTAssertEqual(asked.reports.count, 0)
    }

    func testTheCrashOfARunThatDiedInTheFunctionDoesNotAskItAgain() async {
        aRunThatCrashed()
        launch(pid: 101)
        asked.hold()
        enable()
        client.receive([crash(pid: 100, end: clock.now)])
        await asked.waitUntilAsked()

        launch(pid: 102)
        enable()
        let entries = await deliver(crash(pid: 101, end: clock.now))
        XCTAssertEqual(crashes(entries).count, 2)
        XCTAssertEqual(asked.reports.count, 0, "or an app that crashes in the function never starts")

        launch(pid: 103)
        enable()
        _ = await deliver(crash(pid: 102, end: clock.now.addingTimeInterval(1)))
        XCTAssertEqual(asked.reports.count, 1)
    }

    func testTheCrashOfARunWhoseFunctionReturnedIsAskedFor() async {
        aRunThatCrashed()
        launch(pid: 101)
        enable()
        _ = await deliver(crash(pid: 100, end: clock.now))
        launch(pid: 102)
        enable()
        _ = await deliver(crash(pid: 101, end: clock.now))
        XCTAssertEqual(asked.reports.count, 1)
    }

    func testASecondCallTakesThePlaceOfTheFirstForTheReportsThatComeAfterIt() async {
        aRunThatCrashed()
        launch(pid: 101)
        enable(["first": logText])
        _ = await deliver(crash(end: clock.now))
        enable(["second": logText])
        _ = await deliver(crash(end: clock.now.addingTimeInterval(1)))
        FSL.enableCrashReports()
        let entries = await deliver(crash(end: clock.now.addingTimeInterval(2)))
        XCTAssertEqual(entries.map { $0.attachments.keys.sorted() }, [["first"], ["second"], []])
    }

    @MainActor
    func testTheExampleOfTheDocs() async throws {
        let logs = FileManager.default.temporaryDirectory.appending(path: "fsl-logs-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: logs) }
        launch(pid: 100)
        let logFile = "\(UUID().uuidString).txt"
        try logText.write(to: logs.appending(path: logFile))

        FSL.setLabels(["logFile": logFile])
        func enableAsInTheDocs() {
            FSL.enableCrashReports(attachments: { report in
                guard let name = report.labels["logFile"], let log = try? Data(contentsOf: logs.appending(path: name)) else { return [:] }
                return ["log": log]
            })
        }
        enableAsInTheDocs()

        FSL.bc.action("pay")
        launch(pid: 101)
        enableAsInTheDocs()
        client.receive([crash(end: clock.now)])
        client.waitForCrashFiles()
        await client.settled()
        XCTAssertEqual(outbox.delivered.map(\.attachments), [["log": logText]])
    }
}
