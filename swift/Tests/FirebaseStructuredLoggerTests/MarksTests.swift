@testable import FirebaseStructuredLogger
import Foundation
import SwiftUI
import XCTest

final class ScreenTests: FSLTestCase {
    private func report(_ message: String = "here") async -> LogPayload {
        FSL.warning(message)
        return await sent().last!
    }

    private func steps(_ entry: LogPayload) -> [String] {
        (entry.breadcrumbs ?? []).filter { $0.type == .nav }.map(\.name)
    }

    func testClosingASheetPutsTheScreenBeneathInFrontWithOneStep() async {
        configure()
        let orders = UUID(), help = UUID()
        client.screenAppeared(orders, "Orders", route: nil, ids: [], enclosing: [])
        _ = await report("under")
        client.screenAppeared(help, "Help", route: nil, ids: [], enclosing: [orders])
        let over = await report("over")
        client.screenDisappeared(help)
        let after = await report("after")
        XCTAssertEqual(over.labels["screen"], "Help")
        XCTAssertEqual(after.labels["screen"], "Orders")
        XCTAssertEqual(steps(after), ["Orders", "Help", "Orders"])
    }

    func testAScreenInsideAnotherIsInFrontWhicheverAppearsFirst() async {
        configure()
        let main = UUID()
        client.screenAppeared(UUID(), "Home", route: nil, ids: [], enclosing: [main])
        client.screenAppeared(main, "Main", route: nil, ids: [], enclosing: [])
        let entry = await report()
        XCTAssertEqual(entry.labels["screen"], "Home")
        XCTAssertEqual(steps(entry), ["Home"])
    }

    func testScreensThatChangePlacesAtOneTimeLeaveOneStep() async {
        configure()
        let main = UUID(), home = UUID()
        let client = client
        await MainActor.run {
            client.screenAppeared(main, "Main", route: nil, ids: [], enclosing: [])
            client.screenAppeared(home, "Home", route: nil, ids: [], enclosing: [main])
        }
        _ = await report()
        await MainActor.run {
            client.screenDisappeared(home)
            client.screenAppeared(UUID(), "Cart", route: nil, ids: [], enclosing: [main])
        }
        let entry = await report("after")
        XCTAssertEqual(steps(entry), ["Home", "Cart"])
    }

    func testTheMainThreadsNextTurnRecordsTheStepWithoutAnyLog() async {
        configure()
        let changedAt = 5.0
        clock.set(changedAt)
        let client = client
        await MainActor.run { client.screenAppeared(UUID(), "Home", route: nil, ids: [], enclosing: []) }
        await withCheckedContinuation { continuation in
            RunLoop.main.perform { continuation.resume() }
        }
        clock.set(400)
        let entry = await report()
        XCTAssertEqual(steps(entry), [], "the step is as old as the change, and so has left the trail")
        XCTAssertEqual(entry.labels["screen"], "Home")
    }

    func testAChangeOfIdsInPlaceIsAStepWithTheNewPath() async {
        configure()
        let item = UUID()
        client.screenAppeared(item, "Item", route: "/shops/:shop/items/:id", ids: ["4", "1"], enclosing: [])
        _ = await report()
        client.screenChanged(item, "Item", route: "/shops/:shop/items/:id", ids: ["4", "2"])
        let entry = await report("after")
        XCTAssertEqual(entry.labels["route"], "/shops/:shop/items/:id")
        XCTAssertEqual(entry.labels["path"], "/shops/4/items/2")
        XCTAssertEqual(entry.breadcrumbs?.filter { $0.type == .nav }.map { $0.data["path"] }, ["/shops/4/items/1", "/shops/4/items/2"])
    }

    func testASegmentLeftWithoutAnIdStaysAndNoRouteMeansNoPath() async {
        configure()
        client.navigatedTo("Item", route: "/shops/:shop/items/:id", ids: ["4"])
        let short = await report()
        client.navigatedTo("Home")
        let bare = await report("bare")
        XCTAssertEqual(short.labels["path"], "/shops/4/items/:id")
        XCTAssertNil(bare.labels["route"])
        XCTAssertNil(bare.labels["path"])
        XCTAssertEqual(bare.breadcrumbs?.last?.data, [:])
    }

    func testAScreenNamedByCallComesBackWhenTheSheetOverItCloses() async {
        configure()
        let help = UUID()
        client.navigatedTo("Web")
        client.screenAppeared(help, "Help", route: nil, ids: [], enclosing: [])
        let over = await report("over")
        client.screenDisappeared(help)
        let after = await report("after")
        XCTAssertEqual(over.labels["screen"], "Help")
        XCTAssertEqual(after.labels["screen"], "Web")
        XCTAssertEqual(steps(after), ["Web", "Help", "Web"])
    }

    func testTheScreenNamedLastIsInFront() async {
        configure()
        client.screenAppeared(UUID(), "Orders", route: nil, ids: [], enclosing: [])
        client.navigatedTo("Scanner")
        let entry = await report()
        XCTAssertEqual(entry.labels["screen"], "Scanner")
        XCTAssertEqual(steps(entry), ["Orders", "Scanner"])
    }

    func testASwipeBackThatIsTakenBackChangesNothing() async {
        configure()
        let menu = UUID(), item = UUID()
        client.screenAppeared(item, "Item", route: nil, ids: [], enclosing: [])
        _ = await report()
        client.screenAppeared(menu, "Menu", route: nil, ids: [], enclosing: [], isOnlyPeeking: true)
        let during = await report("during")
        client.screenDisappeared(menu)
        let after = await report("after")
        XCTAssertEqual(during.labels["screen"], "Item")
        XCTAssertEqual(after.labels["screen"], "Item")
        XCTAssertEqual(steps(after), ["Item"])
    }

    func testASwipeBackThatIsCompletedPutsTheScreenBeneathInFront() async {
        configure()
        let item = UUID()
        client.screenAppeared(item, "Item", route: nil, ids: [], enclosing: [])
        _ = await report()
        client.screenAppeared(UUID(), "Menu", route: nil, ids: [], enclosing: [], isOnlyPeeking: true)
        client.screenDisappeared(item)
        let after = await report("after")
        XCTAssertEqual(after.labels["screen"], "Menu")
        XCTAssertEqual(steps(after), ["Item", "Menu"])
    }

    func testASwipeBackFromAScreenWithNoMarkEndsWithTheTransition() async {
        configure()
        let menu = UUID()
        client.screenAppeared(menu, "Menu", route: nil, ids: [], enclosing: [], isOnlyPeeking: true)
        let during = await report("during")
        client.peekedScreenStayed(menu)
        let after = await report("after")
        XCTAssertNil(during.labels["screen"])
        XCTAssertEqual(after.labels["screen"], "Menu")
        XCTAssertEqual(steps(after), ["Menu"])
    }

    func testWithoutConsentTheScreenIsStillALabelAndNoStep() async {
        configure(.notGranted)
        client.navigatedTo("Checkout")
        FSL.sendFeedback("wrong total")
        let entry = await sent().last!
        XCTAssertEqual(entry.labels["screen"], "Checkout")
        XCTAssertNil(entry.breadcrumbs)
        configure(.granted)
        let later = await report()
        XCTAssertEqual(steps(later), [])
    }

    func testSigningOutKeepsTheScreenAndForgettingTheSessionForgetsIt() async {
        configure()
        client.navigatedTo("Account")
        FSL.clearUser()
        let signedOut = await report()
        client.resetSession()
        let reset = await report("reset")
        XCTAssertEqual(signedOut.labels["screen"], "Account")
        XCTAssertNil(reset.labels["screen"])
    }

    private final class Window {}

    func testAScreenShownAgainWithItsWindowIsInFrontOfOneThatAppearedMeanwhile() async {
        configure()
        let window = Window(), message = UUID(), toast = UUID()
        client.screenAppeared(message, "Message", route: nil, ids: [], enclosing: [])
        client.viewAppeared(toast, "toast", enclosing: [])
        client.markIsInWindow(message, ObjectIdentifier(window), isHidden: false)
        client.markIsInWindow(toast, ObjectIdentifier(window), isHidden: false)
        _ = await report()
        client.windowChanged(ObjectIdentifier(window), isHidden: true)
        client.screenAppeared(UUID(), "Cart", route: nil, ids: [], enclosing: [])
        client.viewAppeared(UUID(), "total", enclosing: [])
        let hidden = await report("hidden")
        client.windowChanged(ObjectIdentifier(window), isHidden: false)
        let shown = await report("shown")
        XCTAssertEqual(hidden.labels["screen"], "Cart")
        XCTAssertEqual(hidden.labels["view"], "total")
        XCTAssertEqual(shown.labels["screen"], "Message")
        XCTAssertEqual(shown.labels["view"], "total › toast")
        XCTAssertEqual(steps(shown), ["Message", "Cart", "Message"])
    }

    func testAWindowHiddenAndShownInOneUpdateLeavesNoStep() async {
        configure()
        let window = Window(), home = UUID(), message = UUID()
        client.screenAppeared(home, "Home", route: nil, ids: [], enclosing: [])
        client.screenAppeared(message, "Message", route: nil, ids: [], enclosing: [])
        client.markIsInWindow(message, ObjectIdentifier(window), isHidden: false)
        _ = await report()
        let client = client
        let key = ObjectIdentifier(window)
        await MainActor.run {
            client.windowChanged(key, isHidden: true)
            client.windowChanged(key, isHidden: false)
        }
        let entry = await report("after")
        XCTAssertEqual(steps(entry), ["Message"])
    }

    func testAMarkThatMovesOutOfAHiddenWindowCountsAgain() async {
        configure()
        let hidden = Window(), visible = Window(), card = UUID()
        client.viewAppeared(card, "card", enclosing: [])
        client.markIsInWindow(card, ObjectIdentifier(hidden), isHidden: true)
        let before = await report()
        client.markIsInWindow(card, ObjectIdentifier(visible), isHidden: false)
        let after = await report("after")
        XCTAssertNil(before.labels["view"])
        XCTAssertEqual(after.labels["view"], "card")
    }

    func testAMarkWhoseStorageIsReleasedEnds() async {
        configure()
        let home = UUID(), help = UUID(), card = UUID()
        client.screenAppeared(home, "Home", route: nil, ids: [], enclosing: [])
        client.screenAppeared(help, "Help", route: nil, ids: [], enclosing: [])
        client.viewAppeared(card, "card", enclosing: [])
        _ = await report()
        client.markStorageReleased(help)
        client.markStorageReleased(card)
        let entry = await report("after")
        XCTAssertEqual(entry.labels["screen"], "Home")
        XCTAssertNil(entry.labels["view"])
        XCTAssertEqual(steps(entry), ["Help", "Home"])
    }

    func testForgettingTheSessionForgetsMarkedScreensAndViewsButNotWhichWindowIsHidden() async {
        configure()
        let window = Window(), card = UUID()
        client.screenAppeared(UUID(), "Home", route: nil, ids: [], enclosing: [])
        client.viewAppeared(card, "card", enclosing: [])
        client.markIsInWindow(card, ObjectIdentifier(window), isHidden: true)
        client.resetSession()
        let reset = await report()
        client.viewAppeared(card, "card", enclosing: [])
        let again = await report("again")
        XCTAssertNil(reset.labels["screen"])
        XCTAssertNil(again.labels["view"])
    }

    private func cover(_ id: UUID, _ name: String = "Locked", enclosing: [UUID] = []) {
        client.screenAppeared(id, name, route: nil, ids: [], enclosing: enclosing, coversTheOthers: true)
    }

    private func appear(_ id: UUID, _ name: String, enclosing: [UUID] = []) {
        client.screenAppeared(id, name, route: nil, ids: [], enclosing: enclosing)
    }

    func testAListThatAppearsUnderAScreenThatCoversTheOthersChangesNothingUntilItGoes() async {
        configure()
        let locked = UUID()
        cover(locked)
        _ = await report()
        appear(UUID(), "Orders")
        let under = await report("under")
        client.screenDisappeared(locked)
        let after = await report("after")
        XCTAssertEqual(under.labels["screen"], "Locked")
        XCTAssertEqual(steps(under), ["Locked"])
        XCTAssertEqual(after.labels["screen"], "Orders")
        XCTAssertEqual(steps(after), ["Locked", "Orders"])
    }

    func testAScreenNamedByCallUnderACoverIsAStepOnceTheCoverGoes() async {
        configure()
        client.navigatedTo("Home")
        let locked = UUID()
        cover(locked)
        _ = await report()
        client.navigatedTo("Order", route: "/orders/:id", ids: ["7"])
        let under = await report("under")
        client.screenDisappeared(locked)
        let after = await report("after")
        XCTAssertEqual(under.labels["screen"], "Locked")
        XCTAssertNil(under.labels["path"])
        XCTAssertEqual(steps(under), ["Home", "Locked"])
        XCTAssertEqual(after.labels["path"], "/orders/7")
        XCTAssertEqual(steps(after), ["Home", "Locked", "Order"])
    }

    func testAScreenInsideACoverCountsWithItWhicheverAppearsFirst() async {
        configure()
        let locked = UUID()
        appear(UUID(), "PinPad", enclosing: [locked])
        cover(locked)
        appear(UUID(), "Orders")
        let first = await report()
        appear(UUID(), "Help", enclosing: [locked])
        let second = await report("second")
        XCTAssertEqual(first.labels["screen"], "PinPad")
        XCTAssertEqual(second.labels["screen"], "Help")
    }

    func testOfTwoCoversTheOneShownLastWins() async {
        configure()
        let locked = UUID(), update = UUID(), pinPad = UUID()
        appear(UUID(), "Orders")
        cover(locked)
        cover(update, "Update")
        appear(pinPad, "PinPad", enclosing: [locked])
        let both = await report()
        client.screenDisappeared(update)
        let one = await report("one")
        client.screenDisappeared(pinPad)
        client.screenDisappeared(locked)
        let none = await report("none")
        XCTAssertEqual(both.labels["screen"], "Update")
        XCTAssertEqual(one.labels["screen"], "PinPad")
        XCTAssertEqual(none.labels["screen"], "Orders")
    }

    func testACoverInAHiddenWindowCoversNothing() async {
        configure()
        let window = Window(), locked = UUID()
        appear(UUID(), "Orders")
        cover(locked)
        client.markIsInWindow(locked, ObjectIdentifier(window), isHidden: false)
        _ = await report()
        client.windowChanged(ObjectIdentifier(window), isHidden: true)
        let hidden = await report("hidden")
        client.windowChanged(ObjectIdentifier(window), isHidden: false)
        let shown = await report("shown")
        XCTAssertEqual(hidden.labels["screen"], "Orders")
        XCTAssertEqual(shown.labels["screen"], "Locked")
        XCTAssertEqual(steps(shown), ["Locked", "Orders", "Locked"])
    }

    func testAMarkThatStopsCoveringLetsTheScreenShownLastBeInFront() async {
        configure()
        let locked = UUID()
        cover(locked)
        appear(UUID(), "Orders")
        _ = await report()
        client.screenChanged(locked, "Locked", route: nil, ids: [], coversTheOthers: false)
        let after = await report("after")
        XCTAssertEqual(after.labels["screen"], "Orders")
        XCTAssertEqual(steps(after), ["Locked", "Orders"])
    }

    func testViewsAreJoinedOutsideInThenInTheOrderTheyAppeared() async {
        configure()
        let card = UUID(), payment = UUID(), coupon = UUID()
        client.viewAppeared(UUID(), "badge", enclosing: [card])
        client.viewAppeared(card, "card", enclosing: [])
        client.viewAppeared(coupon, "coupon", enclosing: [payment])
        client.viewAppeared(payment, "payment", enclosing: [])
        let all = await report()
        client.viewDisappeared(coupon)
        client.viewDisappeared(payment)
        let without = await report("without")
        XCTAssertEqual(all.labels["view"], "card › badge › payment › coupon")
        XCTAssertEqual(without.labels["view"], "card › badge")
        XCTAssertEqual(steps(without), [])
    }

    func testThePlaceLabelsReplaceEveryLabelOfWhereTheFormIs() async {
        configure()
        client.navigatedTo("Home")
        let home = FSL.currentPlaceLabels()
        XCTAssertEqual(Set(home.keys), ["screen", "route", "path", "view"])
        client.navigatedTo("Feedback", route: "/feedback")
        client.viewAppeared(UUID(), "attachment", enclosing: [])
        FSL.sendFeedback("lost", labels: home)
        let entry = await sent().last!
        XCTAssertEqual(entry.labels["screen"], "Home")
        XCTAssertNil(entry.labels["route"])
        XCTAssertNil(entry.labels["path"])
        XCTAssertNil(entry.labels["view"])
    }

    func testOneErrorOnTwoScreensIsTwoErrorsAndActionsBeforeAScreenDoNotCount() async {
        struct Broken: Error {}
        configure()
        func fail() { FSL.error("broken", Broken()) }
        client.navigatedTo("A")
        fail()
        client.navigatedTo("B")
        fail()
        FSL.bc.action("first")
        client.navigatedTo("C")
        fail()
        FSL.bc.action("second")
        client.navigatedTo("C")
        fail()
        let keys = await sent().compactMap { $0.labels["repeatKey"] }
        guard keys.count == 4 else { return XCTFail("\(keys.count) errors were sent in full, not 4") }
        XCTAssertNotEqual(keys[0], keys[1])
        XCTAssertEqual(keys[2], keys[3])
    }

    func testASummaryNamesThePlaceOfTheLastRepeatAndNoView() async {
        struct Broken: Error {}
        configure(limits: RateLimitConfig(duplicateLimit: 1))
        client.navigatedTo("Checkout", route: "/orders/:id", ids: ["7"])
        client.viewAppeared(UUID(), "payment", enclosing: [])
        for _ in 0..<3 { FSL.error("broken", Broken()) }
        client.navigatedTo("Home")
        client.enteredBackground()
        let summary = await sent().last!
        XCTAssertEqual(summary.labels["screen"], "Checkout")
        XCTAssertEqual(summary.labels["path"], "/orders/7")
        XCTAssertNil(summary.labels["view"])
        XCTAssertNil(summary.breadcrumbs)
    }
}

final class ActionMarkTests: FSLTestCase {
    private final class Value: @unchecked Sendable {
        var saved = false
        var animation: Animation?
    }

    private func binding(_ value: Value) -> Binding<Bool> {
        Binding(
            get: { value.saved },
            set: { new, transaction in
                value.animation = transaction.animation
                FSL.warning("set")
                value.saved = new
            }
        )
    }

    func testAChangeThroughTheBindingIsAStepBeforeTheValueIsSetAndKeepsTheAnimation() async {
        configure()
        let value = Value()
        let marked = binding(value).fslAction("save_card")
        marked.transaction(Transaction(animation: .easeIn)).wrappedValue = true
        let entry = await sent().last!
        XCTAssertTrue(value.saved)
        XCTAssertTrue(marked.wrappedValue)
        XCTAssertEqual(value.animation, .easeIn)
        XCTAssertEqual(entry.trail, ["action:save_card"])
    }

    func testAChangeTheAppMakesItselfIsNoStep() async {
        configure()
        let value = Value()
        _ = binding(value).fslAction("save_card")
        value.saved = true
        FSL.warning("after")
        let entry = await sent().last!
        XCTAssertEqual(entry.trail, [])
    }

    @MainActor
    func testAButtonsStepComesBeforeItsAction() async {
        configure()
        let action = recording("tap_pay") { FSL.warning("in the action") }
        action()
        let entry = await sent().last!
        XCTAssertEqual(entry.trail, ["action:tap_pay"])
    }

    @MainActor
    func testATitleLiteralIsTranslatedAndATitleFromAVariableIsNot() throws {
        func label(of button: Button<Text>) throws -> Text {
            try XCTUnwrap(Mirror(reflecting: button).descendant("label") as? Text)
        }
        let fromALiteral = try label(of: Button("pay.title", fslAction: "tap_pay") {})
        let title = "pay.title"
        let fromAVariable = try label(of: Button(title, fslAction: "tap_pay") {})
        XCTAssertEqual(fromALiteral, Text(LocalizedStringKey("pay.title")))
        XCTAssertNotEqual(fromALiteral, Text(verbatim: "pay.title"))
        XCTAssertEqual(fromAVariable, Text(title))
    }

    @MainActor
    func testEveryFormOfButtonCompiles() {
        let title = "Pay"
        let resource = LocalizedStringResource("pay.title")
        let image = ImageResource(name: "card", bundle: .main)
        _ = Button(fslAction: "a") {} label: { Text("x") }
        _ = Button(role: .destructive, fslAction: "a") {} label: { Image(systemName: "cart") }
        _ = Button("Pay", fslAction: "a") {}
        _ = Button("Pay", role: .cancel, fslAction: "a") {}
        _ = Button(title, fslAction: "a") {}
        _ = Button(title, role: .cancel, fslAction: "a") {}
        _ = Button(resource, fslAction: "a") {}
        _ = Button(resource, role: .cancel, fslAction: "a") {}
        _ = Button("Pay", systemImage: "cart", fslAction: "a") {}
        _ = Button("Pay", systemImage: "cart", role: .cancel, fslAction: "a") {}
        _ = Button(title, systemImage: "cart", fslAction: "a") {}
        _ = Button(resource, systemImage: "cart", fslAction: "a") {}
        _ = Button("Pay", image: image, fslAction: "a") {}
        _ = Button("Pay", image: image, role: .cancel, fslAction: "a") {}
        _ = Button(title, image: image, fslAction: "a") {}
        _ = Button(resource, image: image, fslAction: "a") {}
    }
}
