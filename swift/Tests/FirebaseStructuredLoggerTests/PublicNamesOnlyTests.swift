import FirebaseStructuredLogger
import XCTest

final class PublicNamesOnlyTests: XCTestCase {
    func testAnAppCanReadTheNamesOfItsLabels() {
        let labels: FSL.Labels = [.init("screen"): "Checkout", "orderId": "7"]
        XCTAssertEqual(labels.keys.map(\.name).sorted(), ["orderId", "screen"])
    }
}
