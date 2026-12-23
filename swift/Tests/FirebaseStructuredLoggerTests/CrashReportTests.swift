@testable import FirebaseStructuredLogger
import Foundation
import MetricKit
import os
import XCTest

final class CrashReportTests: FSLTestCase {
    private var runsFolder: URL { URL(filePath: "\(folder.path(percentEncoded: false).dropLast())-runs", directoryHint: .isDirectory) }
    private let listening = OSAllocatedUnfairLock(initialState: 0)

    private func records() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: runsFolder.path(percentEncoded: false))) ?? [])
            .filter { $0.hasPrefix("run-") }.sorted()
    }

    private func record(_ name: String) throws -> RunRecord {
        try JSONDecoder().decode(RunRecord.self, from: Data(contentsOf: runsFolder.appending(path: name)))
    }

    /// A new run of the app: a process of its own, over the same folders.
    private func launch(
        pid: Int32, version: String = "1.0", consent: Consent? = .granted, crashReports: Bool = true,
        hangSeverity: LogSeverity = .warning, minSeverity: LogSeverity? = nil
    ) {
        client = FSLClient(
            now: { [clock] in clock.now }, elapsed: { [clock] in clock.elapsed }, environment: [:], folder: folder,
            run: FSLClient.Run(processId: pid, appVersion: version, appBuild: "1", appBinary: "App"),
            startListening: { [listening] _ in listening.withLock { $0 += 1 } }
        )
        FSLClient.replaceShared(with: client)
        if let consent { configure(consent, minSeverity: minSeverity, releaseId: "release-\(version)") }
        if crashReports { FSL.enableCrashReports(hangSeverity: hangSeverity) }
    }

    private func deliver(_ reports: CrashReport...) async -> [LogPayload] {
        client.receive(reports)
        return await sent()
    }

    private func aRunThatPays(pid: Int32 = 100, step: StaticString = "pay") {
        launch(pid: pid)
        FSL.setUser("user-\(pid)")
        client.navigatedTo("Checkout", route: "/orders/:id", ids: ["42"])
        FSL.bc.action(step)
    }

    func testTheReportTellsOfTheRunThatCrashedAndNotOfTheOneThatSendsIt() async {
        aRunThatPays()
        clock.set(20)
        FSL.bc.state("cart_emptied")
        clock.set(90)
        launch(pid: 200, version: "1.1")
        FSL.bc.action("after_update")
        let entries = await deliver(crash(end: clock.now))

        XCTAssertEqual(entries.map(\.message), ["The app crashed"])
        let entry = entries[0]
        XCTAssertEqual(entry.severity, .error)
        XCTAssertEqual(entry.labels["releaseId"], "release-1.0")
        XCTAssertEqual(entry.labels["userId"], "user-100")
        XCTAssertEqual(entry.labels["screen"], "Checkout")
        XCTAssertEqual(entry.labels["path"], "/orders/42")
        XCTAssertEqual(entry.labels["errorType"], "EXC_BREAKPOINT")
        XCTAssertEqual(entry.labels["errorCategory"], "crash")
        XCTAssertEqual(entry.labels["sentLate"], "true")
        XCTAssertNotNil(entry.labels["clientEntryId"])
        XCTAssertNil(entry.labels["repeatKey"])
        XCTAssertEqual(entry.timestamp, "2030-01-01T00:00:20.000Z", "the record's last change")
        XCTAssertEqual(entry.trail, ["nav:Checkout", "action:pay", "state:cart_emptied"])
        XCTAssertEqual(entry.error?.name, "EXC_BREAKPOINT")
        XCTAssertEqual(entry.error?.stack, "EXC_BREAKPOINT: crash\n    at App+0x45dc (App:1:1)")
        XCTAssertEqual(entry.error?.nativeStack, """
        libswiftCore \(systemUUID.uuidString) 0x10 pc
        App \(appUUID.uuidString) 0x45dc
        dyld \(systemUUID.uuidString) 0x20
        """)
    }

    func testTheRecordIsFoundByTheProcessId() async {
        aRunThatPays(pid: 100, step: "first_run")
        clock.set(10)
        aRunThatPays(pid: 101, step: "second_run")
        clock.set(20)
        launch(pid: 102)
        let entries = await deliver(crash(pid: 100, end: clock.now))
        XCTAssertEqual(entries[0].trail.last, "action:first_run")
        XCTAssertEqual(entries[0].labels["userId"], "user-100")
    }

    func testAProcessIdUsedTwiceTakesTheNewestRunThatHadStartedByThen() async {
        aRunThatPays(pid: 100, step: "old")
        clock.set(10)
        aRunThatPays(pid: 100, step: "crashed")
        let crashedAt = clock.now
        clock.set(100)
        aRunThatPays(pid: 100, step: "later")
        clock.set(200)
        launch(pid: 102)
        let entries = await deliver(crash(pid: 100, end: crashedAt))
        XCTAssertEqual(entries[0].trail.last, "action:crashed")
    }

    func testAProcessIdOfAnotherReleaseIsNotTaken() async {
        aRunThatPays(pid: 100)
        launch(pid: 101, version: "1.1")
        let entries = await deliver(crash(pid: 100, version: "0.9", build: "3", end: clock.now))
        XCTAssertNil(entries[0].breadcrumbs)
        XCTAssertEqual(entries[0].labels["releaseId"], "0.9+3")
    }

    func testWithNoProcessIdTheNewestEarlierRunOfTheSameReleaseIsTaken() async {
        aRunThatPays(pid: 100, step: "older")
        clock.set(10)
        aRunThatPays(pid: 101, step: "newer")
        clock.set(20)
        launch(pid: 102)
        FSL.bc.action("this_run")
        let entries = await deliver(crash(pid: nil, end: clock.now))
        XCTAssertEqual(entries[0].trail.last, "action:newer")
    }

    func testWithNoRecordTheReportSaysWhatItCanAlone() async {
        launch(pid: 200)
        let end = clock.now.addingTimeInterval(-500)
        let entries = await deliver(crash(pid: 7, version: "0.9", end: end))
        XCTAssertNil(entries[0].breadcrumbs)
        XCTAssertNil(entries[0].labels["userId"])
        XCTAssertEqual(entries[0].labels["appId"], "example-app")
        XCTAssertEqual(entries[0].labels["releaseId"], "0.9+1")
        XCTAssertEqual(entries[0].labels["platform"], "ios")
        XCTAssertEqual(entries[0].timestamp, end.iso8601WithMilliseconds)
        XCTAssertEqual(entries[0].labels["sentLate"], "true")
    }

    func testSeveralCrashesAtOnceEachFindTheirOwnRunOldestFirst() async {
        aRunThatPays(pid: 100, step: "first_run")
        let first = clock.now
        clock.set(10)
        aRunThatPays(pid: 101, step: "second_run")
        let second = clock.now
        clock.set(20)
        launch(pid: 102)
        let entries = await deliver(crash(pid: 101, end: second), crash(pid: 100, end: first))
        XCTAssertEqual(entries.map(\.trail.last), ["action:first_run", "action:second_run"])
    }

    func testTheSameReportGivenTwiceIsSentOnceAlsoAfterARestart() async {
        aRunThatPays()
        launch(pid: 200)
        let report = crash(end: clock.now)
        _ = await deliver(report)
        var entries = await deliver(report)
        XCTAssertEqual(entries.count, 1)
        launch(pid: 201)
        entries = await deliver(report)
        XCTAssertEqual(entries.count, 1)
        entries = await deliver(crash(end: clock.now, type: "EXC_BAD_ACCESS"))
        XCTAssertEqual(entries.count, 2)
    }

    func testAReportSpendsNoBudgetAndIsNotCountedAsARepeat() async {
        launch(pid: 200)
        for _ in 0..<60 { FSL.warning("noise") }
        for index in 0..<6 {
            _ = await deliver(crash(pid: nil, end: clock.now.addingTimeInterval(Double(index))))
        }
        let entries = await sent()
        XCTAssertEqual(entries.filter { $0.message == "The app crashed" }.count, 6)
    }

    func testAReportBeforeConfigureAndBeforeEnableWaits() async {
        aRunThatPays()
        launch(pid: 200, consent: nil, crashReports: false)
        client.receive([crash(end: clock.now)])
        var entries = await sent()
        XCTAssertEqual(entries.count, 0)
        configure(releaseId: "release-1.0")
        entries = await sent()
        XCTAssertEqual(entries.count, 0, "not before the app asked for crash reports")
        FSL.enableCrashReports()
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["The app crashed"])
        XCTAssertEqual(entries[0].trail.last, "action:pay")
    }

    func testEnableBeforeConfigureWritesTheRecordOnceTheConsentIsKnown() async throws {
        launch(pid: 200, consent: nil)
        FSL.bc.action("early")
        XCTAssertEqual(records(), [])
        client.receive([crash(pid: 7, end: clock.now)])
        configure()
        XCTAssertEqual(records().count, 1)
        XCTAssertEqual(try record(records()[0]).trail.count, 1)
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["The app crashed"])
    }

    func testAReportWhileConsentIsPendingWaitsOnThePhone() async {
        aRunThatPays()
        launch(pid: 200, consent: .pending)
        var entries = await deliver(crash(end: clock.now))
        XCTAssertEqual(entries.count, 0)
        XCTAssertEqual(client.waitingEntryCount, 1)
        FSL.setConsent(.granted)
        entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["The app crashed"])
        XCTAssertEqual(entries[0].timestamp, "2030-01-01T00:00:00.000Z")
    }

    func testAfterANoAReportIsDroppedForGood() async {
        aRunThatPays()
        launch(pid: 200, consent: .notGranted)
        let report = crash(end: clock.now)
        _ = await deliver(report)
        XCTAssertEqual(client.waitingEntryCount, 0)
        FSL.setConsent(.granted)
        let entries = await deliver(report)
        XCTAssertEqual(entries.count, 0)
    }

    func testEnableCalledTwiceListensOnceAndTakesTheSecondSeverity() async {
        launch(pid: 200)
        FSL.enableCrashReports(hangSeverity: .error)
        XCTAssertEqual(listening.withLock { $0 }, 1)
        let entries = await deliver(freeze(end: clock.now))
        XCTAssertEqual(entries.map(\.severity), [.error])
    }

    func testAFreezeIsAWarningWithItsLengthUnlessTheAppSaysOtherwise() async {
        launch(pid: 200)
        var entries = await deliver(freeze(end: clock.now))
        XCTAssertEqual(entries.map(\.message), ["The app froze for 6.2 s"])
        XCTAssertEqual(entries[0].severity, .warning)
        XCTAssertEqual(entries[0].labels["errorType"], "Hang")
        XCTAssertNil(entries[0].labels["errorCategory"])
        XCTAssertEqual(entries[0].error?.stack, "Hang: freeze\n    at App+0x600 (App:1:1)")
        XCTAssertEqual(entries[0].error?.nativeStack, """
        App \(appUUID.uuidString) 0x600 pc
        App \(appUUID.uuidString) 0x500
        dyld \(systemUUID.uuidString) 0x20
        """, "the innermost first, as for an error")

        launch(pid: 201, hangSeverity: .error)
        entries = await deliver(freeze(seconds: 8, end: clock.now))
        XCTAssertEqual(entries.last?.severity, .error)
        XCTAssertEqual(entries.last?.message, "The app froze for 8.0 s")
    }

    func testAFreezeHasNoTrailAndNoPlaceAndACrashOfTheSameRunHasBoth() async {
        launch(pid: 100, crashReports: false)
        FSL.setUser("user-1", labels: ["plan": "pro"])
        FSL.enableCrashReports()
        client.navigatedTo("Checkout", route: "/orders/:id", ids: ["42"])
        client.viewAppeared(UUID(), "OrderSummary", enclosing: [])
        clock.set(20)
        FSL.bc.action("pay")
        clock.set(90)
        launch(pid: 200, version: "1.1")
        let end = clock.now.addingTimeInterval(-30)
        let entries = await deliver(freeze(end: end), crash(end: end))

        let frozen = entries.first { $0.message == "The app froze for 6.2 s" }!
        let crashed = entries.first { $0.message == "The app crashed" }!
        XCTAssertNil(frozen.breadcrumbs)
        for name in ["screen", "route", "path", "view"] {
            XCTAssertNil(frozen.labels[name], name)
            XCTAssertNotNil(crashed.labels[name], name)
        }
        XCTAssertEqual(crashed.trail, ["nav:Checkout", "action:pay"])
        XCTAssertEqual(frozen.timestamp, end.iso8601WithMilliseconds)
        XCTAssertEqual(crashed.timestamp, "2030-01-01T00:00:20.000Z")
        for name in ["appId", "releaseId", "userId", "plan", "osVersion", "deviceModel"] {
            XCTAssertNotNil(frozen.labels[name], name)
            XCTAssertEqual(frozen.labels[name], crashed.labels[name], name)
        }
    }

    func testAFreezeOfARunThatRestoredItsSessionNamesTheUser() async {
        launch(pid: 100)
        FSL.bc.action("open")
        FSL.setUser("user-1", labels: ["plan": "pro"])
        launch(pid: 200)
        let frozen = await deliver(freeze(end: clock.now)).first
        XCTAssertEqual(frozen?.labels["userId"], "user-1")
        XCTAssertEqual(frozen?.labels["plan"], "pro")
    }

    func testAFreezeOfARunWhoseUserChangedNamesNoUser() async {
        launch(pid: 100)
        FSL.setUser("user-1", labels: ["plan": "pro"])
        FSL.clearUser()
        FSL.setUser("user-2", labels: ["plan": "free"])
        launch(pid: 200)
        let entries = await deliver(freeze(end: clock.now), crash(end: clock.now))
        let frozen = entries.first { $0.message == "The app froze for 6.2 s" }!
        let crashed = entries.first { $0.message == "The app crashed" }!
        XCTAssertNil(frozen.labels["userId"])
        XCTAssertNil(frozen.labels["plan"])
        XCTAssertEqual(frozen.labels["releaseId"], "release-1.0")
        XCTAssertEqual(crashed.labels["userId"], "user-2")
        XCTAssertEqual(crashed.labels["plan"], "free")
    }

    func testTheAppsLabelsOfTheRunAreOnItsCrashAndItsFreezeAlsoAfterItsUserChanged() async {
        launch(pid: 100)
        FSL.setLabels(["store": "north", "plan": "basic"])
        FSL.setUser("user-1", labels: ["plan": "pro"])
        FSL.clearUser()
        FSL.setUser("user-2")
        FSL.setLabels(["store": "south"])
        launch(pid: 200)
        FSL.setLabels(["store": "west"])
        let entries = await deliver(freeze(end: clock.now), crash(end: clock.now))
        XCTAssertEqual(entries.map { $0.labels["store"] }, ["south", "south"])
        XCTAssertEqual(entries.map { $0.labels["plan"] }, ["basic", "basic"])
    }

    func testAFreezeBelowTheSeverityFloorIsNotSentAndACrashIs() async {
        launch(pid: 200, hangSeverity: .info, minSeverity: .warning)
        let entries = await deliver(freeze(end: clock.now), crash(end: clock.now))
        XCTAssertEqual(entries.map(\.message), ["The app crashed"])
    }

    func testAnEndlessRecursionKeepsItsNewestHundredLines() async {
        launch(pid: 200)
        let stack = (0..<400).map { ("App", UInt64($0)) }
        let entries = await deliver(crash(end: clock.now, stack: stack))
        let lines = entries[0].error!.nativeStack!.split(separator: "\n")
        XCTAssertEqual(lines.count, 100)
        XCTAssertEqual(lines.first, "App \(appUUID.uuidString) 0x0 pc")
        XCTAssertEqual(lines.last, "App \(appUUID.uuidString) 0x63")
    }

    func testAStackWithNoFrameOfTheAppNamesTheFirstPlace() async {
        launch(pid: 200)
        let entries = await deliver(crash(end: clock.now, stack: [("libsystem_c.dylib", 0x1a), ("dyld", 0x20)]))
        XCTAssertEqual(entries[0].error?.stack, "EXC_BREAKPOINT: crash\n    at libsystem_c.dylib+0x1a (libsystem_c.dylib:1:1)")
    }

    func testAReportThatCouldNotBeSentWaitsAndIsSentOnce() async {
        launch(pid: 200)
        outbox.works = false
        _ = await deliver(crash(pid: nil, end: clock.now))
        XCTAssertEqual(client.waitingEntryCount, 1)
        outbox.works = true
        launch(pid: 201)
        var entries = await sent()
        XCTAssertEqual(entries.count, 1)
        client.minutePassed()
        entries = await sent()
        XCTAssertEqual(entries.count, 1)
    }

    func testWithCrashReportsOffThereIsNoRecord() {
        launch(pid: 100, crashReports: false)
        FSL.setUser("user-1")
        FSL.bc.action("pay")
        FSL.warning("slow")
        XCTAssertEqual(records(), [])
    }

    func testTheRecordIsOnDiskWhenACallReturnsAndHoldsNoLogLines() throws {
        launch(pid: 100)
        FSL.bc.action("pay")
        var written = try record(records()[0])
        XCTAssertEqual(written.processId, 100)
        XCTAssertEqual(written.labels["releaseId"], "release-1.0")
        XCTAssertEqual(written.trail.count, 1)

        FSL.setUser("user-1", labels: ["plan": "free"])
        FSL.warning("a line that could hold a name")
        written = try record(records()[0])
        XCTAssertEqual(written.labels["userId"], "user-1")
        XCTAssertEqual(written.labels["plan"], "free")
        XCTAssertFalse(String(describing: written).contains("could hold a name"))

        FSL.clearUser()
        written = try record(records()[0])
        XCTAssertNil(written.labels["userId"])
        XCTAssertEqual(written.trail.count, 0)
    }

    func testAMemoryWarningIsInTheRecordWhenItsCallReturns() throws {
        launch(pid: 100)
        client.memoryRanShort()
        let written = try record(records()[0])
        XCTAssertEqual(written.trail.compactMap(LogPayload.Breadcrumb.init).map(\.name), ["memory_warning"])
    }

    func testAScreenThatCameInTheSameTurnAsTheCrashIsInTheRecord() throws {
        launch(pid: 100)
        client.screenAppeared(UUID(), "Menu", route: nil, ids: [], enclosing: [])
        let written = try record(records()[0])
        XCTAssertEqual(written.labels["screen"], "Menu")
        XCTAssertEqual(written.trail.compactMap(LogPayload.Breadcrumb.init).map(\.name), ["Menu"])
    }

    func testARecordIsNotWrittenAgainWhenNothingInItChanged() throws {
        launch(pid: 100)
        FSL.bc.action("pay")
        clock.set(30)
        FSL.info("nothing of the record changes")
        XCTAssertEqual(try record(records()[0]).changedAtMilliseconds, TestClock.sessionStart.millisecondsSince1970)
    }

    func testTheRecordsOfTheLastFiveRunsAreKept() {
        for pid in Int32(1)...8 {
            clock.advance(1)
            launch(pid: pid)
        }
        XCTAssertEqual(records().map { $0.split(separator: "-").last }, ["4.json", "5.json", "6.json", "7.json", "8.json"])
    }

    func testANoDeletesTheRecordsAndWritesNoneAfter() {
        aRunThatPays()
        launch(pid: 101)
        XCTAssertEqual(records().count, 2)
        FSL.setConsent(.notGranted)
        XCTAssertEqual(records(), [])
        FSL.bc.action("pay")
        FSL.setUser("user-1")
        XCTAssertEqual(records(), [])
        FSL.setConsent(.granted)
        XCTAssertEqual(records().count, 1)
    }

    func testANoDeletesTheRecordsOfAnAppThatNoLongerAsksForCrashReports() {
        aRunThatPays()
        launch(pid: 101, consent: .notGranted, crashReports: false)
        XCTAssertEqual(records(), [])
    }

    func testTheRecordsAreLeftOutOfBackups() throws {
        aRunThatPays()
        let values = try URL(filePath: runsFolder.path(percentEncoded: false)).resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
    }

    func testTheErrorTypeOfACrash() {
        XCTAssertEqual(CrashReport.errorType(exceptionName: "NSRangeException", exceptionType: 10, signal: 6), "NSRangeException")
        XCTAssertEqual(CrashReport.errorType(exceptionName: nil, exceptionType: 1, signal: 11), "EXC_BAD_ACCESS")
        XCTAssertEqual(CrashReport.errorType(exceptionName: nil, exceptionType: nil, signal: 6), "SIGABRT")
        XCTAssertEqual(CrashReport.errorType(exceptionName: nil, exceptionType: nil, signal: nil), "Crash")
    }

    func testReadsWhatMetricKitGivesBeforeIOS27() throws {
        let end = TestClock.sessionStart
        let payload = try MetricKitObjects.payload(pid: 4321, end: end, stack: [("libswiftCore", 0x10), ("App", 0x45dc)], hang: 6200)
        let reports = CrashReport.all(in: payload)
        XCTAssertEqual(reports.map(\.message), ["The app crashed", "The app froze for 6.2 s"])
        XCTAssertEqual(reports.map(\.errorType), ["EXC_BREAKPOINT", "Hang"])
        XCTAssertEqual(reports.map(\.processId), [4321, 4321])
        XCTAssertEqual(reports.map(\.appVersion), ["2.0", "2.0"])
        XCTAssertEqual(reports.map(\.appBuild), ["7", "7"])
        XCTAssertEqual(reports.map(\.end), [end, end])
        XCTAssertEqual(reports[0].stackLines, ["libswiftCore \(appUUID.uuidString) 0x10 pc", "App \(appUUID.uuidString) 0x45dc"])
        XCTAssertEqual(reports[1].stackLines, ["App \(appUUID.uuidString) 0x45dc pc", "libswiftCore \(appUUID.uuidString) 0x10"])
    }

    func testAnUnavailableProcessIdIsNone() throws {
        let payload = try MetricKitObjects.payload(pid: -1, end: TestClock.sessionStart, stack: [("App", 1)], hang: 1000)
        XCTAssertEqual(CrashReport.all(in: payload).map(\.processId), [nil, nil])
    }

    /// Apple's own limit, found here: should it go away, the crash of a deep recursion gets its stack.
    func testMetricKitWritesNoStackForVeryDeepRecursionAndTheCrashIsStillReported() throws {
        let deep = (0..<300).map { ("App", UInt64($0)) }
        let payload = try MetricKitObjects.payload(pid: 1, end: TestClock.sessionStart, stack: deep, hang: 1000)
        let report = CrashReport.all(in: payload)[0]
        XCTAssertEqual(report.message, "The app crashed")
        XCTAssertEqual(report.stackLines, [])
        XCTAssertEqual(report.stack(appBinary: "App"), "EXC_BREAKPOINT: crash")
    }

    #if canImport(StateReporting)
    func testReadsWhatMetricKitGivesFromIOS27() throws {
        guard #available(iOS 27.0, macOS 27.0, *) else { throw XCTSkip("iOS 27 and later") }
        let frame = { (offset: Int, below: String) in
            "{\"binaryUUID\":\"\(appUUID.uuidString)\",\"address\":\(4_294_967_296 + offset),\"offsetIntoBinaryTextSegment\":\(offset),\"sampleCount\":1,\"subFrames\":[\(below)]}"
        }
        let tree = """
        {"callStackPerThread":true,"binaryInfo":[{"uuid":"\(appUUID.uuidString)","name":"App"}],
         "callStackThreads":[{"threadAttributed":false,"rootFrames":[\(frame(1, ""))]},
                             {"threadAttributed":true,"rootFrames":[\(frame(16, frame(17884, "")))]}]}
        """
        let report = { (diagnostic: String) throws -> CrashReport in
            let json = """
            {"version":"2.0.0","timeRange":{"begin":0,"end":60},\(diagnostic),
             "environment":{"regionFormat":"GB","osVersion":{"platform":"iOS","number":"27.0","buildNumber":"x"},
             "deviceType":"iPhone18,1","platformArchitecture":"arm64e","lowPowerModeEnabled":false,"isTestFlightApp":false,
             "applicationVersion":"2.0","applicationBuildVersion":"7","bundleIdentifier":"com.example.app","pid":4321,
             "signpostData":[],"states":[]}}
            """
            return try XCTUnwrap(CrashReport(JSONDecoder().decode(DiagnosticReport.self, from: Data(json.utf8))))
        }
        let crashed = try report("\"crashDiagnostic\":{\"callStackTree\":\(tree),\"exceptionType\":6,\"signal\":5}")
        XCTAssertEqual(crashed.message, "The app crashed")
        XCTAssertEqual(crashed.errorType, "EXC_BREAKPOINT")
        XCTAssertEqual(crashed.processId, 4321)
        XCTAssertEqual(crashed.appVersion, "2.0")
        XCTAssertEqual(crashed.appBuild, "7")
        XCTAssertEqual(crashed.end, Date(timeIntervalSinceReferenceDate: 60))
        XCTAssertEqual(crashed.stackLines, ["App \(appUUID.uuidString) 0x10 pc", "App \(appUUID.uuidString) 0x45dc"])

        let froze = try report("\"hangDiagnostic\":{\"callStackTree\":\(tree),\"hangDuration\":{\"value\":6200,\"unit\":\"ms\"}}")
        XCTAssertEqual(froze.message, "The app froze for 6.2 s")
        XCTAssertEqual(froze.stackLines, ["App \(appUUID.uuidString) 0x45dc pc", "App \(appUUID.uuidString) 0x10"])
    }
    #endif

    func testOnlyOneOfApplesInterfacesIsHeard() {
        if #available(iOS 27.0, macOS 27.0, *) {
            XCTAssertEqual(CrashReportListener.interfaceOfThisSystem, .metricManager)
        } else {
            XCTAssertEqual(CrashReportListener.interfaceOfThisSystem, .mxMetricManager)
        }
    }

    func testNoCrashHandlerIsInstalled() async throws {
        let signals = [SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGSEGV, SIGTRAP, SIGSYS, SIGPIPE]
        let handlers = {
            signals.map { signal -> String in
                var action = sigaction()
                sigaction(signal, nil, &action)
                return String(describing: action.__sigaction_u.__sa_handler.map { unsafeBitCast($0, to: Int.self) })
            } + [String(describing: NSGetUncaughtExceptionHandler().map { unsafeBitCast($0, to: Int.self) })]
        }
        let before = handlers()
        client = FSLClient(observesSystem: true, folder: folder)
        FSLClient.replaceShared(with: client)
        configure()
        FSL.enableCrashReports()
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(handlers(), before)
    }
}

