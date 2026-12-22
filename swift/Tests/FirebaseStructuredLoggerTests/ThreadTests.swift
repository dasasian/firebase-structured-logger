@testable import FirebaseStructuredLogger
import Foundation
import XCTest

private actor Logger {
    func log() { FSL.warning("from an actor") }
}

final class ThreadTests: FSLTestCase {
    private static let actions: [StaticString] = ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7"]

    func testAnActionDirectlyFollowedByAnErrorIsInItsTrailOnEveryThread() async {
        configure(limits: RateLimitConfig(burstLimit: 100_000))
        for round in 0..<200 {
            client.clearUser()
            DispatchQueue.concurrentPerform(iterations: Self.actions.count) { thread in
                FSL.bc.action(Self.actions[thread])
                FSL.error("round \(round) thread \(thread)", PlainStructError())
            }
        }
        let entries = await sent()
        XCTAssertEqual(entries.count, 1600)
        for entry in entries {
            let words = entry.message.split(separator: " ")
            let own = "action:t\(words[3])"
            XCTAssertEqual(entry.trail.filter { $0 == own }.count, 1, entry.message)
            XCTAssertLessThanOrEqual(entry.trail.filter { $0.hasPrefix("action:") }.count, 8)
        }
    }

    func testManyThreadsAtOnceLoseNothingAndKeepEachThreadsOrder() async {
        configure(limits: RateLimitConfig(burstLimit: 100_000))
        let client = client
        DispatchQueue.concurrentPerform(iterations: 16) { thread in
            for index in 0..<100 {
                FSL.setUser("user-\(thread)", labels: ["thread": "\(thread)"])
                FSL.bc.state("s")
                FSL.warning("\(thread) \(index)")
                client.connectionChanged(isOnline: index.isMultiple(of: 2))
                if index == 50 { FSL.setConsent(.granted) }
                if index == 60 { FSL.clearUser() }
            }
        }
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages.count, 1600)
        for thread in 0..<16 {
            XCTAssertEqual(messages.filter { $0.hasPrefix("\(thread) ") }, (0..<100).map { "\(thread) \($0)" })
        }
    }

    func testEveryCallWorksFromAnyIsolation() async {
        configure()
        await MainActor.run { FSL.warning("from the main actor") }
        await Logger().log()
        await Task.detached { FSL.warning("from a detached task") }.value
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["from the main actor", "from an actor", "from a detached task"])
    }

    func testAnErrorThatLogsWhileItIsDescribedDoesNotDeadlock() async {
        struct Talkative: LocalizedError {
            var errorDescription: String? {
                FSL.warning("while being described")
                return "talkative"
            }
        }
        configure()
        FSL.error("broke", Talkative())
        let messages = await sent().map(\.message)
        XCTAssertEqual(messages, ["while being described", "broke"])
    }
}
