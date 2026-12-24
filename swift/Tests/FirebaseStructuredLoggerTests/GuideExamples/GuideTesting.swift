import FirebaseStructuredLogger
import FirebaseStructuredLoggerTesting
import XCTest

final class PaymentLoggingTests: XCTestCase {
    private struct CardDeclined: Error {}

    func testAFailedPaymentIsLoggedWithTheStepBeforeIt() async throws {
        let capture = captureEntries()
        FSL.configure(appId: "test", releaseId: "test", consent: .granted, logFunction: capture.logFunction)
        resetSession()

        FSL.bc.action("tap_pay")
        FSL.error("payment failed", CardDeclined())
        await capture.settled()

        let entry = try XCTUnwrap(capture.entries.last { $0.message == "payment failed" })
        XCTAssertEqual(entry.error?.name, "CardDeclined")
        XCTAssertEqual(entry.breadcrumbs?.last?.name, "tap_pay")
    }
}
