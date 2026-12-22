@testable import FirebaseStructuredLogger
import FirebaseStructuredLoggerTesting
import Foundation
import XCTest

extension FSL.LabelKey {
    fileprivate static let orderId: Self = "orderId"
}

private struct Order: Encodable, Sendable {
    let id: Int
    let paid: Bool
    let at: Date
}

final class PayloadTests: FSLTestCase {
    func testLabelsWinInTheWebsOrder() async throws {
        configure()
        FSL.setUser("user-1", labels: ["plan": "pro", "region": "north", "platform": "from-user"])
        FSL.warning("w", labels: ["region": "south", .orderId: "7", .init("releaseId"): "other"])
        let entries = await sent()
        let labels = try XCTUnwrap(entries.first?.labels)
        XCTAssertEqual(labels["region"], "south")
        XCTAssertEqual(labels["plan"], "pro")
        XCTAssertEqual(labels["orderId"], "7")
        XCTAssertEqual(labels["platform"], "from-user")
        XCTAssertEqual(labels["releaseId"], "other")
        XCTAssertEqual(labels["userId"], "user-1")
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

    func testANilLabelReplacesAndIsNotSent() async throws {
        configure()
        FSL.setUser("user-1")
        FSL.warning("w", labels: ["userId": nil, "platform": nil, "nothing": nil])
        let entries = await sent()
        let payload = try XCTUnwrap(entries.first)
        XCTAssertNil(payload.labels["userId"])
        XCTAssertNil(payload.labels["platform"])
        XCTAssertNil(payload.labels["nothing"])
        let json = String(decoding: try JSONEncoder().encode(payload), as: UTF8.self)
        XCTAssertFalse(json.contains("null"), json)
    }

    func testContextAndTheTwoFormsOfThePayloadHoldTheSame() async throws {
        configure()
        FSL.bc.action("pay")
        FSL.error(
            "broke", SaveError.diskFull,
            context: ["order": Order(id: 7, paid: true, at: clock.now), "items": 3, "ratio": 0.5, "names": ["a"], "bad": Double.nan],
            attachments: ["shot": Data([1, 2, 3])]
        )
        let entries = await sent()
        let payload = try XCTUnwrap(entries.first)
        let encoded = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(payload)) as? [String: Any])
        XCTAssertEqual(encoded as NSDictionary, payload.jsonObject as NSDictionary)
        XCTAssertTrue(JSONSerialization.isValidJSONObject(payload.jsonObject))

        let jsonPayload = try XCTUnwrap(encoded["jsonPayload"] as? [String: Any])
        let context = try XCTUnwrap(jsonPayload["context"] as? [String: Any])
        XCTAssertEqual(context["order"] as? NSDictionary, ["id": 7, "paid": true, "at": "2030-01-01T00:00:00.000Z"])
        XCTAssertEqual(context["items"] as? Int, 3)
        XCTAssertEqual(context["ratio"] as? Double, 0.5)
        XCTAssertEqual(context["bad"] as? String, "NaN")
        XCTAssertEqual((encoded["attachments"] as? [String: String])?["shot"], "AQID")
        let step = try XCTUnwrap((jsonPayload["breadcrumbs"] as? [[String: Any]])?.first)
        XCTAssertEqual(step["timestamp"] as? Int64, 1_893_456_000_000)
    }

    func testAttachmentsOverTheLimitAreLeftOutAndNamed() async throws {
        configure(maxAttachmentBytes: 10)
        FSL.sendFeedback("hello", attachments: ["a": Data(count: 8), "b": Data(count: 5), "c": Data(count: 2)])
        let entries = await sent()
        let payload = try XCTUnwrap(entries.first)
        XCTAssertEqual(payload.attachments.keys.sorted(), ["a", "c"])
        XCTAssertEqual(payload.labels["attachmentsFailed"], "b")
    }

    func testAFailedSendIsLostAndTheNextGoes() async {
        configure()
        outbox.works = false
        FSL.warning("lost")
        await client.settled()
        outbox.works = true
        FSL.warning("next")
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["next"])
        XCTAssertEqual(outbox.refused.count, 1)
    }

    func testBeforeConfigureAnEntryIsDropped() async {
        FSL.error("early", PlainStructError())
        FSL.sendFeedback("early")
        FSL.setUser("user-1")
        configure()
        FSL.warning("after")
        let entries = await sent()
        XCTAssertEqual(entries.map(\.message), ["after"])
        XCTAssertEqual(entries[0].trail, [])
        XCTAssertEqual(entries[0].labels["userId"], "user-1")
    }

    func testASecondConfigureReplacesTheFirst() async {
        configure(.pending, limits: RateLimitConfig(burstLimit: 4, reservedForErrors: 0))
        FSL.setUser("user-1")
        FSL.bc.action("pay")
        FSL.warning("waiting")
        FSL.warning("waiting too")

        let second = Outbox()
        FSL.configure(appId: "second-app", releaseId: "2.0.0", consent: .granted, rateLimitOptions: RateLimitConfig(burstLimit: 4, reservedForErrors: 0)) {
            try await second.send($0)
        }
        FSL.warning("third")
        FSL.warning("fourth")
        FSL.warning("over the budget, which was not renewed")
        await client.settled()

        XCTAssertEqual(outbox.messages, [])
        XCTAssertEqual(second.messages, ["waiting", "waiting too", "third", "fourth"])
        XCTAssertEqual(second.delivered[0].labels["appId"], "example-app", "an entry is written once")
        XCTAssertEqual(second.delivered[2].labels["appId"], "second-app")
        XCTAssertNil(second.delivered[2].labels["userId"], "the user is set again, as on the web")
        XCTAssertEqual(second.delivered[2].trail, ["action:pay"])
    }

    func testAnXcodePreviewSendsNothing() async {
        startNewClient(environment: ["XCODE_RUNNING_FOR_PREVIEWS": "1"])
        configure()
        FSL.error("broke", PlainStructError())
        FSL.sendFeedback("hello")
        let entries = await sent()
        XCTAssertEqual(entries.count, 0)
        XCTAssertEqual(outbox.started, 0)
    }

    func testTheTestLog() async {
        configure()
        FSL.sendTestLog()
        let entries = await sent()
        #if DEBUG
        XCTAssertEqual(entries.map(\.severity), [.error, .warning, .info])
        #else
        XCTAssertEqual(entries.map(\.severity), [.error, .warning])
        #endif
        XCTAssertEqual(Set(entries.map { $0.labels["errorType"] }), ["fsl-verify"])
        XCTAssertEqual(entries[0].context?["test"]?.foundationValue as? Bool, true)
    }

    func testTheTestingProduct() async {
        let capture = captureEntries()
        FSL.configure(appId: "example-app", releaseId: "1.0.0", consent: .granted, logFunction: capture.logFunction)
        for index in 0..<20 { FSL.warning("w\(index)") }
        await capture.settled()
        XCTAssertEqual(capture.entries.map { $0.jsonObject["message"] as? String }, (0..<20).map { "w\($0)" })

        for _ in 0..<60 { FSL.warning("spend") }
        FSL.bc.action("pay")
        client.connectionStartsAs(isOnline: true)
        resetSession()
        client.connectionChanged(isOnline: true)
        let fresh = captureEntries()
        FSL.configure(appId: "example-app", releaseId: "1.0.0", consent: .granted, logFunction: fresh.logFunction)
        FSL.warning("after")
        await fresh.settled()
        XCTAssertEqual(fresh.entries.map(\.message), ["after"])
        XCTAssertEqual(fresh.entries.first?.trail, ["state:connection_back"])
    }
}
