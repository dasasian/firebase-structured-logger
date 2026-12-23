import FirebaseStructuredLogger
import FirebaseStructuredLoggerTesting
import XCTest

final class PublicPayloadTests: XCTestCase {
    private struct SaveError: Error {}

    func testAnAppsTestReadsWhatWasSentAndEmptiesTheCapture() async throws {
        let capture = captureEntries()
        FSL.configure(appId: "example-app", releaseId: "1.0.0", consent: .granted, logFunction: capture.logFunction)
        resetSession()
        FSLClient.shared.navigatedTo("Checkout", route: "/orders/:id", ids: ["7"])
        FSL.bc.action("tap_pay")
        FSL.error("save failed", SaveError(), context: ["items": 3], attachments: ["note": Data("x".utf8)])
        await capture.settled()

        let entry = try XCTUnwrap(capture.entries.last)
        XCTAssertEqual(entry.message, "save failed")
        XCTAssertEqual(entry.severity, .error)
        XCTAssertEqual(entry.labels["screen"], "Checkout")
        XCTAssertNil(entry.timestamp)
        XCTAssertEqual(entry.attachments["note"], Data("x".utf8))
        XCTAssertEqual(entry.breadcrumbs?.map(\.name), ["Checkout", "tap_pay"])
        XCTAssertEqual(entry.breadcrumbs?.first?.type, .nav)
        XCTAssertEqual(entry.breadcrumbs?.first?.data["path"], "/orders/7")
        XCTAssertEqual(entry.context["items"] as? Int64, 3)
        XCTAssertEqual(entry.error?.name, "SaveError")

        capture.clear()
        XCTAssertTrue(capture.entries.isEmpty)
    }
}
