import Foundation
import XCTest

final class PrivacyManifestTests: XCTestCase {
    func testTheManifestListsTheMostFslCanCollectAndNoTracking() throws {
        let source = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/FirebaseStructuredLogger/PrivacyInfo.xcprivacy")
        let manifest = try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: source), format: nil) as? [String: Any])
        let collected = try XCTUnwrap(manifest["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
        XCTAssertEqual(
            collected.compactMap { $0["NSPrivacyCollectedDataType"] as? String },
            ["CrashData", "PerformanceData", "OtherDiagnosticData", "ProductInteraction", "UserID", "CustomerSupport"].map { "NSPrivacyCollectedDataType\($0)" }
        )
        XCTAssertEqual(collected.compactMap { $0["NSPrivacyCollectedDataTypeLinked"] as? Bool }, Array(repeating: true, count: 6))
        XCTAssertEqual(collected.compactMap { $0["NSPrivacyCollectedDataTypeTracking"] as? Bool }, Array(repeating: false, count: 6))
        XCTAssertEqual(manifest["NSPrivacyTracking"] as? Bool, false)
    }
}
