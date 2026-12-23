@testable import FirebaseStructuredLogger
import Foundation
import XCTest

final class TrailTests: FSLTestCase {
    private func trailOfAWarning() async -> [String] {
        let before = outbox.delivered.count
        FSL.warning("look \(before)")
        return await sent().last?.trail ?? []
    }

    func testAStepFromBeforeConfigureIsKept() async {
        FSL.bc.action("opened_link")
        configure()
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["action:opened_link"])
    }

    func testStepsSaidFromCode() async {
        configure()
        FSL.bc.action("refresh_menu")
        FSL.bc.state("cart_emptied")
        FSL.bc.handledError(SaveError.tooBig(name: "Ann"))
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["action:refresh_menu", "state:cart_emptied", "error:SaveError.tooBig"])
    }

    func testFiftyStepsAreKeptAndTheOldestGoes() async {
        configure()
        for index in 0..<60 { client.addStep(action: "step\(index)") }
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail.count, 50)
        XCTAssertEqual(trail.first, "action:step10")
    }

    func testAStepOfFiveMinutesIsGone() async {
        configure()
        FSL.bc.action("old")
        clock.set(2)
        FSL.bc.action("newer")
        clock.set(301)
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["action:newer"])
    }

    func testClearUserEmptiesTheTrailAndForgetsThePerson() async {
        configure()
        FSL.setUser("user-1", labels: ["plan": "pro"])
        FSL.bc.action("edit_profile")
        FSL.clearUser()
        FSL.warning("after")
        let entry = await sent().last
        XCTAssertEqual(entry?.trail, [])
        XCTAssertNil(entry?.labels["userId"])
        XCTAssertNil(entry?.labels["plan"])
    }

    func testOnlyAChangeOfConnectionOrBackgroundIsAStep() async {
        configure()
        client.connectionStartsAs(isOnline: false)
        client.appStartsInFront()
        client.connectionChanged(isOnline: false)
        client.enteredForeground()
        let atTheStart = await trailOfAWarning()
        XCTAssertEqual(atTheStart, [])

        client.connectionChanged(isOnline: true)
        client.enteredBackground()
        client.enteredBackground()
        client.enteredForeground()
        let later = await trailOfAWarning()
        XCTAssertEqual(later, ["state:connection_back", "state:app_background", "state:app_foreground"])
    }

    func testAMemoryWarningIsAStep() async {
        configure()
        client.memoryRanShort()
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["state:memory_warning"])
    }

    func testTwoMemoryWarningsInARowAreOneStep() async {
        configure()
        client.memoryRanShort()
        client.memoryRanShort()
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["state:memory_warning"])
    }

    func testAMemoryWarningAfterAnotherStepIsAStepAgain() async {
        configure()
        client.memoryRanShort()
        FSL.bc.action("open_photo")
        client.memoryRanShort()
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["state:memory_warning", "action:open_photo", "state:memory_warning"])
    }

    func testAMemoryWarningThatLeftTheTrailDoesNotHoldBackTheNext() async {
        configure()
        client.memoryRanShort()
        clock.set(301)
        client.memoryRanShort()
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["state:memory_warning"])
    }

    func testAMemoryWarningWithoutConsentIsNoStep() async {
        configure(.notGranted)
        client.memoryRanShort()
        configure(.granted)
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, [])
    }

    func testAnErrorIsAStepOfLaterEntriesAndNeverTwiceInARow() async {
        configure()
        FSL.error("one", PlainStructError())
        FSL.error("two", PlainStructError())
        let entries = await sent()
        XCTAssertEqual(entries.map(\.trail), [[], ["error:PlainStructError"]])
        let trail = await trailOfAWarning()
        XCTAssertEqual(trail, ["error:PlainStructError"])
    }
}
