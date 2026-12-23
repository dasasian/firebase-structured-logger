@testable import FirebaseStructuredLogger
import Foundation
import XCTest

private final class Menu {
    var items = 0
}

private final class Refusal: Error {}

private actor Uploader {
    private var steps = 0

    func upload() async -> Int {
        await FSL.trace("upload") { run in
            await run.step("one") { steps += 1 }
        }
        return steps
    }
}

final class TraceTests: FSLTestCase {
    private func configureWithLimits(_ consent: Consent = .granted, limits: RateLimitConfig = RateLimitConfig()) {
        configure(consent, limits: limits)
        FSL.configureTraces(["load_menu": TraceLimits(warnAfter: .seconds(3), steps: ["fetch": .seconds(1)])])
    }

    private func warnings() async -> [LogPayload] {
        client.checkTraces()
        return await sent()
    }

    func testASlowRunIsOneWarningWithItsSteps() async {
        configureWithLimits()
        let run = FSL.startTrace("load_menu")
        await run.step("read") { clock.advance(0.5) }
        clock.advance(2)
        var none = await warnings()
        XCTAssertEqual(none.count, 0)
        clock.advance(0.5)
        none = await warnings()
        let again = await warnings()
        XCTAssertEqual(again.count, 1)
        let warning = again[0]
        XCTAssertEqual(warning.message, "load_menu slow: passed 3000 ms, still waiting")
        XCTAssertEqual(warning.severity, .warning)
        XCTAssertEqual(warning.labels["trace"], "load_menu")
        XCTAssertEqual(warning.labels["slow"], "trace")
        XCTAssertNil(warning.labels["step"])
        XCTAssertNotNil(warning.labels["run"])
        let timing = warning.context["timing"] as? [String: Any]
        XCTAssertEqual(timing?["elapsedMs"] as? Int64, 3000)
        XCTAssertEqual(timing?["limitMs"] as? Int64, 3000)
        XCTAssertEqual(timing?["steps"] as? [String: Int64], ["read": 500])
        XCTAssertEqual(timing?["waiting"] as? [String], [])
        run.end()
    }

    func testASlowStepIsNamed() async {
        configureWithLimits()
        await FSL.trace("load_menu") { run in
            await run.step("fetch") {
                clock.advance(1)
                client.checkTraces()
            }
        }
        let entry = await sent().first!
        XCTAssertEqual(entry.message, "load_menu slow: fetch passed 1000 ms, still waiting")
        XCTAssertEqual(entry.labels["slow"], "step")
        XCTAssertEqual(entry.labels["step"], "fetch")
        XCTAssertEqual((entry.context["timing"] as? [String: Any])?["waiting"] as? [String], ["fetch"])
    }

    func testARunThatEndedInTimeSendsNothingAndATraceWithNoLimitsNever() async {
        configureWithLimits()
        await FSL.trace("load_menu") { _ in }
        let unnamed = FSL.startTrace("other")
        clock.advance(100)
        let all = await warnings()
        XCTAssertEqual(all.count, 0)
        unnamed.end()
    }

    func testAChangeOfThePhonesDateDoesNotMakeARunSlow() async {
        configureWithLimits()
        let run = FSL.startTrace("load_menu")
        clock.changeThePhonesDate(by: 3600)
        let all = await warnings()
        XCTAssertEqual(all.count, 0)
        run.end()
    }

    func testARunDuringWhichTheAppWasInTheBackgroundIsNotJudged() async {
        configureWithLimits()
        let wentAway = FSL.startTrace("load_menu")
        client.enteredBackground()
        let startedAway = FSL.startTrace("load_menu")
        clock.advance(10)
        var all = await warnings()
        client.enteredForeground()
        clock.advance(10)
        all = await warnings()
        XCTAssertEqual(all.count, 0)
        wentAway.end()
        startedAway.end()
        let later = FSL.startTrace("load_menu")
        clock.advance(3)
        all = await warnings()
        XCTAssertEqual(all.count, 1)
        later.end()
    }

    func testASlowRunSpendsTheBudget() async {
        configureWithLimits(limits: RateLimitConfig(burstLimit: 1, reservedForErrors: 0))
        let run = FSL.startTrace("load_menu")
        clock.advance(3)
        client.checkTraces()
        FSL.warning("one more")
        let all = await sent()
        XCTAssertEqual(all.count, 1)
        run.end()
    }

    func testAFailedStepIsInTheTrailInnerFirstAndTheErrorIsTheSame() async {
        configureWithLimits()
        let refusal = Refusal()
        do {
            try await FSL.trace("load_menu") { run in
                try await run.step("outer") {
                    try await run.step("inner") { throw refusal }
                }
            }
            XCTFail("the error did not reach the caller")
        } catch {
            XCTAssertTrue(error as AnyObject === refusal)
        }
        FSL.warning("after")
        let entry = await sent().last!
        XCTAssertEqual(entry.trail, ["state:inner failed", "state:outer failed"])
    }

    func testACancelledCallIsNoFailedStep() async {
        configureWithLimits()
        let cancellations: [any Error] = [
            CancellationError(),
            URLError(.cancelled),
            NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled),
            CocoaError(.userCancelled),
        ]
        let run = FSL.startTrace("load_menu")
        for cancellation in cancellations {
            try? await run.step("fetch") { throw cancellation }
        }
        try? await run.step("fetch") { throw URLError(.timedOut) }
        run.end()
        FSL.warning("after")
        let entry = await sent().last!
        XCTAssertEqual(entry.trail, ["state:fetch failed"])
    }

    func testAStepAfterTheEndRunsAndAddsNothing() async throws {
        configureWithLimits()
        let run = FSL.startTrace("load_menu")
        run.end()
        run.end()
        let result = await run.step("fetch") { 7 }
        try? await run.step("fetch") { throw Refusal() }
        clock.advance(10)
        let none = await warnings()
        XCTAssertEqual(result, 7)
        XCTAssertEqual(none.count, 0)
        FSL.warning("after")
        let entry = await sent().last!
        XCTAssertEqual(entry.trail, [])
    }

    private func failedSteps() async -> [String] {
        FSL.warning("steps")
        return await sent().last!.breadcrumbs?.filter { $0.type == .state }.map(\.name) ?? []
    }

    func testAStepInTwoHalvesEndsOnceFromAnyThread() async {
        configureWithLimits()
        let run = FSL.startTrace("load_menu")
        let fine = run.startStep("fine")
        fine.end()
        fine.end(Refusal())
        let failing = run.startStep("failing")
        await Task.detached {
            failing.end(Refusal())
            failing.end(Refusal())
        }.value
        run.end()

        let steps = await failedSteps()
        XCTAssertEqual(steps, ["failing failed"])
    }

    func testAStepEndedAfterItsRunOrLetGoAddsNothing() async {
        configureWithLimits()
        let run = FSL.startTrace("load_menu")
        let begunBefore = run.startStep("begun_before")
        run.end()
        begunBefore.end(Refusal())
        run.startStep("begun_after").end(Refusal())

        let steps = await failedSteps()
        XCTAssertEqual(steps, [])
    }

    func testAStepNeverEndedIsReportedAsSlow() async {
        configureWithLimits()
        let run = FSL.startTrace("load_menu")
        _ = run.startStep("fetch")
        clock.advance(1)

        let reported = await warnings()
        XCTAssertEqual(reported.map(\.message), ["load_menu slow: fetch passed 1000 ms, still waiting"])
        run.end()
    }

    @MainActor
    func testClosuresRunWhereTheCallerRunsWithItsOwnState() async throws {
        configureWithLimits()
        let menu = Menu()
        let loaded = await FSL.trace("load_menu") { run in
            await run.step("fetch") {
                MainActor.assertIsolated()
                await Task.yield()
                menu.items += 1
                return menu
            }
        }
        XCTAssertTrue(loaded === menu)
        let uploaded = await Uploader().upload()
        XCTAssertEqual(uploaded, 1)
    }

    func testTheSharedClientChecksOnItsOwn() async {
        client = FSLClient(elapsed: { [clock] in clock.elapsed }, observesSystem: true, folder: temporaryFolder())
        FSLClient.replaceShared(with: client)
        configureWithLimits()
        let run = FSL.startTrace("load_menu")
        clock.advance(3)
        let deadline = ContinuousClock.now + .seconds(20)
        while outbox.delivered.isEmpty, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(outbox.messages, ["load_menu slow: passed 3000 ms, still waiting"])
        run.end()
    }
}
