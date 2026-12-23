#if canImport(UIKit)
@testable import FirebaseStructuredLogger
import FirebaseStructuredLoggerTesting
import SwiftUI
import UIKit
import XCTest

/// What only iOS has: its windows, its notifications and its model name.
@MainActor
final class IPhoneTests: FSLTestCase {
    @Observable final class Shown {
        var sheet = false
        var item = 1
        var isMessageAdded = false
        var hasTheMessageAppeared = false
    }

    private struct Message: View {
        var body: some View {
            Text("saved").fslView("toast").fslScreen("Message")
        }
    }

    private struct MessageAddedLater: View {
        @Bindable var shown: Shown

        var body: some View {
            VStack {
                if shown.isMessageAdded {
                    Message().onAppear { shown.hasTheMessageAppeared = true }
                }
            }
        }
    }

    private func window(showing content: some View) -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = UIHostingController(rootView: content)
        return window
    }

    private func screenAndView() -> [String?] {
        let labels = FSL.currentPlaceLabels()
        return [labels["screen"] ?? nil, labels["view"] ?? nil]
    }

    private func navSteps() async -> [String] {
        await aTurnOfTheMainThread()
        FSL.warning("steps")
        return await sent().last!.breadcrumbs?.filter { $0.type == .nav }.map(\.name) ?? []
    }

    private func aTurnOfTheMainThread() async {
        await withCheckedContinuation { continuation in
            RunLoop.main.perform { continuation.resume() }
        }
    }

    @Observable final class LockedApp {
        var isLocked = true
        var hasTheListLoaded = false
        var hasTheListAppeared = false
    }

    private struct LockScreenOverAList: View {
        @Bindable var app: LockedApp

        var body: some View {
            ZStack {
                VStack {
                    if app.hasTheListLoaded {
                        Text("orders").fslScreen("Orders").onAppear { app.hasTheListAppeared = true }
                    }
                }
                if app.isLocked {
                    Text("locked").fslScreen("Locked", inFront: true)
                }
            }
        }
    }

    func testAListThatLoadsUnderALockScreenDoesNotNameTheEntry() async {
        configure()
        let app = LockedApp()
        let shown = window(showing: LockScreenOverAList(app: app))
        shown.makeKeyAndVisible()
        defer { shown.isHidden = true }
        await waitUntil { screenAndView() == ["Locked", nil] }

        app.hasTheListLoaded = true
        await waitUntil { app.hasTheListAppeared }
        let stepsWhileLocked = await navSteps()
        XCTAssertEqual(screenAndView(), ["Locked", nil])
        XCTAssertEqual(stepsWhileLocked, ["Locked"])

        app.isLocked = false
        await waitUntil { screenAndView() == ["Orders", nil] }
        let steps = await navSteps()
        XCTAssertEqual(steps, ["Locked", "Orders"])
    }

    private struct Orders: View {
        @Bindable var shown: Shown

        var body: some View {
            VStack {
                Text("orders \(shown.item)")
                if shown.sheet {
                    Text("help").fslView("terms").fslScreen("Help")
                }
            }
            .fslView("list")
                .fslScreen("Orders", route: "/orders/:id", ids: ["\(shown.item)"])
        }
    }

    private func waitUntil(_ done: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        let deadline = ContinuousClock.now + .seconds(20)
        while !done() {
            if ContinuousClock.now > deadline { return XCTFail("SwiftUI did not get there", file: file, line: line) }
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    func testTheModifiersFollowAScreenInsideAnotherAndAChangeOfIds() async throws {
        configure()
        UIView.setAnimationsEnabled(false)
        defer { UIView.setAnimationsEnabled(true) }
        let shown = Shown()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = UIHostingController(rootView: Orders(shown: shown))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func place() -> [String?] {
            let labels = FSL.currentPlaceLabels()
            return [labels["screen"] ?? nil, labels["path"] ?? nil, labels["view"] ?? nil]
        }

        await waitUntil { place() == ["Orders", "/orders/1", "list"] }
        shown.item = 2
        await waitUntil { place() == ["Orders", "/orders/2", "list"] }
        shown.sheet = true
        await waitUntil { place() == ["Help", nil, "list › terms"] }
        shown.sheet = false
        await waitUntil { place() == ["Orders", "/orders/2", "list"] }

        FSL.warning("after")
        let entry = await sent().last!
        XCTAssertEqual(entry.breadcrumbs?.map(\.name), ["Orders", "Orders", "Help", "Orders"])
    }

    func testMarksThatAppearTogetherAreReadFromTheOutsideIn() async {
        configure()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = UIHostingController(
            rootView: VStack {
                VStack { Text("home").fslView("badge").fslScreen("Home") }.fslView("card").fslScreen("Main")
            }
        )
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        await waitUntil { (FSL.currentPlaceLabels()["view"] ?? nil)?.contains("badge") == true }
        XCTAssertEqual(FSL.currentPlaceLabels()["screen"], "Home")
        XCTAssertEqual(FSL.currentPlaceLabels()["view"], "card › badge")
    }

    func testAHiddenWindowsMarksDoNotCountUntilItIsShownAgain() async {
        configure()
        let beneath = window(showing: Text("orders").fslView("list").fslScreen("Orders"))
        beneath.isHidden = false
        defer { beneath.isHidden = true }
        await waitUntil { screenAndView() == ["Orders", "list"] }
        var message: UIWindow? = window(showing: Message())
        weak let released = message

        message?.isHidden = false
        await waitUntil { screenAndView() == ["Message", "list › toast"] }
        _ = await navSteps()
        message?.isHidden = true
        await waitUntil { screenAndView() == ["Orders", "list"] }
        _ = await navSteps()
        message?.isHidden = false
        await waitUntil { screenAndView() == ["Message", "list › toast"] }
        _ = await navSteps()
        message?.isHidden = true
        message = nil
        await waitUntil { released == nil && screenAndView() == ["Orders", "list"] }

        let steps = await navSteps()
        XCTAssertEqual(steps, ["Orders", "Message", "Orders", "Message", "Orders"])
    }

    func testAMarkThatAppearsInAHiddenWindowCountsOnceItIsShown() async {
        configure()
        let shown = Shown()
        let message = window(showing: MessageAddedLater(shown: shown))
        message.isHidden = false
        message.isHidden = true
        defer { message.isHidden = true }

        shown.isMessageAdded = true
        await waitUntil { shown.hasTheMessageAppeared }
        await aTurnOfTheMainThread()
        XCTAssertEqual(screenAndView(), [nil, nil])
        let stepsWhileHidden = await navSteps()
        XCTAssertEqual(stepsWhileHidden, [])
        message.isHidden = false
        await waitUntil { screenAndView() == ["Message", "toast"] }
    }

    func testAMarkDrawsNothing() throws {
        func drawn(_ view: some View) throws -> Data {
            try XCTUnwrap(ImageRenderer(content: view).uiImage?.pngData())
        }
        let plain = Color.green.frame(width: 20, height: 20)
        XCTAssertEqual(try drawn(plain.fslView("card").fslScreen("Home")), try drawn(plain))
    }

    func testResetSessionForgetsTheMarksStillOnShow() async {
        configure()
        let message = window(showing: Message())
        message.isHidden = false
        defer { message.isHidden = true }
        await waitUntil { screenAndView() == ["Message", "toast"] }

        resetSession()

        XCTAssertEqual(screenAndView(), [nil, nil])
    }

    private func screen(_ name: StaticString? = nil) -> UIViewController {
        let controller = UIViewController()
        if let name { controller.fslScreen(name) }
        return controller
    }

    private func visibleWindow(_ root: UIViewController) -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = root
        window.makeKeyAndVisible()
        return window
    }

    private var screenName: String? { FSL.currentPlaceLabels()["screen"] ?? nil }

    private func waitForScreen(_ name: String?, file: StaticString = #filePath, line: UInt = #line) async {
        await waitUntil({ screenName == name }, file: file, line: line)
        await aTurnOfTheMainThread()
    }

    func testAPushAndAPop() async {
        configure()
        let navigation = UINavigationController(rootViewController: screen("Menu"))
        let shown = visibleWindow(navigation)
        defer { shown.isHidden = true }
        await waitForScreen("Menu")

        navigation.pushViewController(screen("Item"), animated: true)
        await waitForScreen("Item")
        navigation.popViewController(animated: true)
        await waitForScreen("Menu")

        let steps = await navSteps()
        XCTAssertEqual(steps, ["Menu", "Item", "Menu"])
    }

    func testAChildControllerIsInsideItsParentAndGoesWithItsView() async {
        configure()
        let parent = screen("Main"), child = screen("Map")
        let shown = visibleWindow(parent)
        defer { shown.isHidden = true }
        await waitForScreen("Main")

        parent.addChild(child)
        parent.view.addSubview(child.view)
        child.didMove(toParent: parent)
        await waitForScreen("Map")
        parent.fslScreen("Start")
        await aTurnOfTheMainThread()
        XCTAssertEqual(screenName, "Map")
        child.view.removeFromSuperview()
        await waitForScreen("Start")

        let steps = await navSteps()
        XCTAssertEqual(steps, ["Main", "Map", "Start"])
    }

    func testASwiftUIScreenInsideAMarkedHostingControllerNamesTheEntry() async {
        configure()
        let hosting = UIHostingController(rootView: VStack { Text("profile").fslScreen("Profile") })
        hosting.fslScreen("Settings")
        let shown = visibleWindow(hosting)
        defer { shown.isHidden = true }

        await waitUntil { screenName == "Profile" }
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(screenName, "Profile")
    }

    func testASwiftUIScreenInsideAControllerThatIsMarkedLaterStillNamesTheEntry() async {
        configure()
        let hosting = UIHostingController(rootView: Text("profile").fslScreen("Profile"))
        let shown = visibleWindow(hosting)
        defer { shown.isHidden = true }
        await waitForScreen("Profile")

        hosting.fslScreen("Settings")
        await aTurnOfTheMainThread()

        XCTAssertEqual(screenName, "Profile")
        let steps = await navSteps()
        XCTAssertEqual(steps, ["Profile"])
    }

    private struct ScannerInSwiftUI: UIViewControllerRepresentable {
        func makeUIViewController(context: Context) -> UIViewController {
            let scanner = UIViewController()
            scanner.fslScreen("Scanner")
            return scanner
        }

        func updateUIViewController(_ controller: UIViewController, context: Context) {}
    }

    func testAMarkedControllerInsideASwiftUIScreenNamesTheEntry() async {
        configure()
        let shown = visibleWindow(UIHostingController(rootView: ScannerInSwiftUI().fslScreen("Orders")))
        defer { shown.isHidden = true }

        await waitUntil { screenName == "Scanner" }
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(screenName, "Scanner")
    }

    func testAControllerInFrontCoversWhatAppearsLaterAndNotWhatIsInsideIt() async {
        configure()
        let root = screen()
        let shown = visibleWindow(root)
        defer { shown.isHidden = true }
        let locked = screen()
        locked.fslScreen("Locked", inFront: true)
        root.addChild(locked)
        root.view.addSubview(locked.view)
        await waitForScreen("Locked")

        let orders = window(showing: Text("orders").fslScreen("Orders"))
        orders.isHidden = false
        defer { orders.isHidden = true }
        let pinPad = screen("PinPad")
        locked.addChild(pinPad)
        locked.view.addSubview(pinPad.view)
        await waitForScreen("PinPad")
        pinPad.view.removeFromSuperview()
        await waitForScreen("Locked")
        locked.view.removeFromSuperview()
        await waitForScreen("Orders")
    }

    func testAControllerInAHiddenWindowDoesNotCountUntilItIsShownAgain() async {
        configure()
        let beneath = visibleWindow(screen("Orders"))
        defer { beneath.isHidden = true }
        await waitForScreen("Orders")
        let message = visibleWindow(screen("Message"))
        await waitForScreen("Message")

        message.isHidden = true
        await waitForScreen("Orders")
        message.isHidden = false
        await waitForScreen("Message")
        message.isHidden = true
        await waitForScreen("Orders")

        let steps = await navSteps()
        XCTAssertEqual(steps, ["Orders", "Message", "Orders", "Message", "Orders"])
    }

    func testAMarkLoadsNoViewAndASecondCallRenamesTheScreen() async {
        configure()
        let controller = UIViewController()
        controller.fslScreen("Item", route: "/items/:id", ids: ["1"])
        XCTAssertFalse(controller.isViewLoaded)
        let shown = visibleWindow(controller)
        defer { shown.isHidden = true }
        await waitForScreen("Item")

        controller.fslScreen("Item", route: "/items/:id", ids: ["2"])

        XCTAssertEqual(FSL.currentPlaceLabels()["path"], "/items/2")
        await aTurnOfTheMainThread()
        controller.fslScreen("Sold out")
        XCTAssertEqual(screenName, "Sold out")
        let steps = await navSteps()
        XCTAssertEqual(steps, ["Item", "Item", "Sold out"])
    }

    func testAMarkAddsNothingToTheControllerAndDoesNotKeepItAlive() async {
        configure()
        let navigation = UINavigationController(rootViewController: screen("Orders"))
        let shown = visibleWindow(navigation)
        defer { shown.isHidden = true }
        await waitForScreen("Orders")
        weak var released: UIViewController?
        do {
            let picker = UIViewController()
            released = picker
            picker.fslScreen("Photos")
            navigation.pushViewController(picker, animated: false)
            await waitForScreen("Photos")
            XCTAssertEqual(picker.view.subviews, [])
            XCTAssertEqual(picker.children, [])
            navigation.popViewController(animated: false)
        }

        await waitUntil { released == nil }
        await waitForScreen("Orders")
    }

    func testTheSystemsOwnNotificationsBecomeSteps() async {
        client = FSLClient(observesSystem: true, folder: temporaryFolder())
        FSLClient.replaceShared(with: client)
        configure()
        await MainActor.run {
            NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: UIApplication.shared)
            NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: UIApplication.shared)
        }
        FSL.warning("look")
        let trail = await sent().last?.trail
        XCTAssertEqual(trail, ["state:app_background", "state:app_foreground"])
    }

    func testTheSystemsMemoryWarningBecomesAStepAlsoInTheBackground() async {
        client = FSLClient(observesSystem: true, folder: temporaryFolder())
        FSLClient.replaceShared(with: client)
        configure()
        await MainActor.run {
            NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: UIApplication.shared)
            NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: UIApplication.shared)
        }
        FSL.warning("look")
        let trail = await sent().last?.trail
        XCTAssertEqual(trail, ["state:app_background", "state:memory_warning"])
    }

    func testTheLabelsOfAPhone() async throws {
        configure()
        FSL.warning("w")
        let entries = await sent()
        let labels = try XCTUnwrap(entries.first?.labels)
        XCTAssertEqual(labels["platform"], "ios")
        XCTAssertTrue(labels["deviceModel"]?.hasPrefix("iPhone") == true)
        XCTAssertNotNil(labels["osVersion"]?.wholeMatch(of: /\d+\.\d+(\.\d+)?/))
        XCTAssertNotNil(labels["clientEntryId"])
        XCTAssertNil(labels["userId"])
        XCTAssertEqual(DeviceLabels.osVersion(OperatingSystemVersion(majorVersion: 18, minorVersion: 5, patchVersion: 0)), "18.5")
        XCTAssertEqual(DeviceLabels.osVersion(OperatingSystemVersion(majorVersion: 17, minorVersion: 0, patchVersion: 3)), "17.0.3")
    }
}
#endif
