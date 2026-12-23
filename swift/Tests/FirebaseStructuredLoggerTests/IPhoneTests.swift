#if canImport(UIKit)
@testable import FirebaseStructuredLogger
import SwiftUI
import UIKit
import XCTest

/// What only iOS has: its windows, its notifications and its model name.
@MainActor
final class IPhoneTests: FSLTestCase {
    @Observable final class Shown {
        var sheet = false
        var item = 1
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
