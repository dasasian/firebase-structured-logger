@testable import FirebaseStructuredLogger
import Foundation
import XCTest

private enum CaseErrors {
    struct PaymentError: Error {}
    struct TimeoutError: Error {}
    struct ParseError: Error {}
    struct SyncError: Error {}
    struct SaveError: Error {}
    struct ExportError: Error {}
    struct StockError: Error {}
    struct CartError: Error {}

    static let byType: [String: any Error] = [
        "PaymentError": PaymentError(),
        "TimeoutError": TimeoutError(),
        "ParseError": ParseError(),
        "SyncError": SyncError(),
        "SaveError": SaveError(),
        "ExportError": ExportError(),
        "StockError": StockError(),
        "CartError": CartError(),
    ]
}

private struct CaseFailure: Error {
    let reason: String
}

private typealias JSON = [String: Any]

private let casesFolder = URL(filePath: #filePath)
    .deletingLastPathComponent().appending(path: "../../../payload-cases").standardized

private enum CaseFormat {
    enum Kind { case text, seconds, count, numberOfEntries, flag, object, list, textList, textMap, textOrNullMap, outcome, refusal }

    static let steps: [String: [String: (Kind, optional: Bool)]] = [
        "screen": ["name": (.text, false), "route": (.text, true), "ids": (.textMap, true)],
        "openView": ["name": (.text, false)],
        "closeView": ["name": (.text, false)],
        "action": ["name": (.text, false)],
        "setUser": ["id": (.text, false), "labels": (.textMap, true)],
        "setLabels": ["labels": (.textOrNullMap, false)],
        "clearUser": [:],
        "error": ["type": (.text, false), "message": (.text, false), "labels": (.textMap, true), "times": (.count, true)],
        "warning": ["message": (.text, false), "labels": (.textMap, true), "times": (.count, true)],
        "feedback": ["text": (.text, false), "labels": (.textMap, true), "placeLabels": (.text, true), "files": (.textList, true), "times": (.count, true)],
        "takePlaceLabels": ["as": (.text, false)],
        "step": ["name": (.text, false), "outcome": (.outcome, false), "startStep": (.flag, true)],
        "offline": [:], "online": [:], "background": [:], "foreground": [:], "wait": [:],
        "sends": ["work": (.flag, false), "refusal": (.refusal, true)],
        "restart": ["releaseId": (.text, true)],
    ]

    static func fits(_ value: Any, _ kind: Kind) -> Bool {
        let number = value as? NSNumber
        let isFlag = number.map { CFGetTypeID($0) == CFBooleanGetTypeID() } ?? false
        switch kind {
        case .text: return (value as? String)?.isEmpty == false
        case .seconds: return !isFlag && (number?.doubleValue ?? -1) >= 0
        case .count: return !isFlag && (number?.doubleValue ?? 0) > 0 && number?.doubleValue.rounded() == number?.doubleValue
        case .flag: return isFlag
        case .object: return value is JSON
        case .numberOfEntries: return !isFlag && (number?.doubleValue ?? -1) >= 0 && number?.doubleValue.rounded() == number?.doubleValue
        case .list: return value is [Any]
        case .textList: return (value as? [String])?.isEmpty == false && !(value as! [String]).contains("")
        case .refusal: return ["entry", "files"].contains(value as? String)
        case .textMap: return value is [String: String]
        case .textOrNullMap: return (value as? JSON)?.values.allSatisfy { $0 is String || $0 is NSNull } == true
        case .outcome: return ["succeeds", "fails", "cancelled"].contains(value as? String)
        }
    }

    static func check(_ value: Any, _ fields: [String: (Kind, optional: Bool)], _ place: String) throws -> JSON {
        guard let object = value as? JSON else { throw CaseFailure(reason: "\(place) is not an object") }
        for key in object.keys where fields[key] == nil {
            throw CaseFailure(reason: "\(place) has an unknown field \"\(key)\"")
        }
        for (key, (kind, optional)) in fields {
            if let found = object[key] {
                if !fits(found, kind) { throw CaseFailure(reason: "\(place) has a wrong field \"\(key)\"") }
            } else if !optional {
                throw CaseFailure(reason: "\(place) lacks the field \"\(key)\"")
            }
        }
        return object
    }

    static func checkCase(_ value: Any) throws -> JSON {
        let found = try check(value, ["promise": (.text, false), "setup": (.object, false), "steps": (.list, false), "entries": (.list, false)], "the case")
        _ = try check(found["setup"]!, ["appId": (.text, false), "releaseId": (.text, false)], "setup")
        let allSteps = found["steps"] as! [Any]
        if allSteps.isEmpty { throw CaseFailure(reason: "the case has no steps") }
        var earlier = 0.0
        for (index, step) in allSteps.enumerated() {
            let place = "step \(index + 1)"
            guard let name = (step as? JSON)?["do"] as? String, let fields = steps[name] else {
                throw CaseFailure(reason: "\(place) has an unknown step")
            }
            let checked = try check(step, fields.merging(["atSeconds": (.seconds, false), "do": (.text, false)]) { $1 }, "\(place) (\(name))")
            let time = (checked["atSeconds"] as! NSNumber).doubleValue
            if time < earlier { throw CaseFailure(reason: "\(place) goes back in time") }
            earlier = time
        }
        for (index, entry) in (found["entries"] as! [Any]).enumerated() {
            let place = "expected entry \(index + 1)"
            let checked = try check(entry, [
                "severity": (.text, false), "message": (.text, false), "labels": (.object, false), "breadcrumbs": (.list, true),
                "carriesError": (.flag, true), "timeSeconds": (.seconds, true), "repeat": (.object, true),
                "refusedFirst": (.flag, true), "report": (.object, true), "times": (.count, true),
            ], place)
            for (key, label) in checked["labels"] as! JSON {
                let platformLabels = ["platform", "browser", "routeSource", "deviceModel", "deviceKind", "osVersion", "clientEntryId"]
                if platformLabels.contains(key) { throw CaseFailure(reason: "\(place) names the label \"\(key)\"") }
                let kind: Kind = ["firstSeen", "lastSeen"].contains(key) ? .seconds : .text
                if !(label is String && kind == .text) && !fits(label, kind) { throw CaseFailure(reason: "\(place) has a wrong label \"\(key)\"") }
            }
            for crumb in checked["breadcrumbs"] as? [Any] ?? [] {
                _ = try check(crumb, ["type": (.text, false), "name": (.text, false), "atSeconds": (.seconds, false), "data": (.object, true)], "\(place), a breadcrumb")
            }
            if let report = checked["report"] {
                _ = try check(report, [
                    "refused": (.numberOfEntries, false), "expired": (.numberOfEntries, false), "noRoom": (.numberOfEntries, false),
                    "lastAnswer": (.text, true),
                ], "\(place), report")
            }
            if let repeated = checked["repeat"] {
                _ = try check(repeated, ["count": (.count, false), "firstSeen": (.seconds, false), "lastSeen": (.seconds, false)], "\(place), repeat")
            }
        }
        return found
    }
}

private final class Session {
    let clock = TestClock()
    let outbox = Outbox()
    private let appId: String
    private var releaseId: String
    private let folder = temporaryFolder()
    private var client: FSLClient!
    private var second = 0
    private var openViews: [(name: String, id: UUID)] = []
    private var placeLabels: [String: FSL.Labels] = [:]

    init(appId: String, releaseId: String) {
        self.appId = appId
        self.releaseId = releaseId
        launch()
    }

    private func launch() {
        openViews = []
        client = FSLClient(now: { [clock] in clock.now }, elapsed: { [clock] in clock.elapsed }, environment: [:], folder: folder)
        FSLClient.replaceShared(with: client)
        client.connectionStartsAs(isOnline: true)
        client.appStartsInFront()
        FSL.configure(appId: appId, releaseId: releaseId, consent: .granted, minSeverity: .warning) { [outbox] in
            try await outbox.send($0)
        }
    }

    deinit {
        try? FileManager.default.removeItem(at: folder)
    }

    func moveClock(to target: Double) async {
        while Double(second + 1) <= target {
            second += 1
            clock.set(Double(second))
            if second.isMultiple(of: 60) { client.minutePassed() }
            await client.settled()
        }
        clock.set(target)
    }

    func play(_ step: JSON) async throws {
        let name = step["do"] as! String
        let labels = FSL.Labels(uniqueKeysWithValues: (step["labels"] as? [String: String] ?? [:]).map { (FSL.LabelKey($0), $1) })
        let times = (step["times"] as? NSNumber)?.intValue ?? 1
        switch name {
        case "screen":
            let ids = step["ids"] as? [String: String] ?? [:]
            let route = step["route"] as? String
            let idsInTheRoutesOrder = (route ?? "").split(separator: "/").filter { $0.hasPrefix(":") }.compactMap { ids[String($0.dropFirst())] }
            client.navigatedTo(step["name"] as! String, route: route, ids: idsInTheRoutesOrder)
        case "openView":
            let view = (name: step["name"] as! String, id: UUID())
            client.viewAppeared(view.id, view.name, enclosing: openViews.map(\.id))
            openViews.append(view)
        case "closeView":
            guard let index = openViews.lastIndex(where: { $0.name == step["name"] as! String }) else {
                throw CaseFailure(reason: "no view of that name is open")
            }
            client.viewDisappeared(openViews.remove(at: index).id)
        case "takePlaceLabels": placeLabels[step["as"] as! String] = FSL.currentPlaceLabels()
        case "step":
            try await playTraceStep(
                step["name"] as! String, outcome: step["outcome"] as! String, inTwoHalves: step["startStep"] as? Bool == true
            )
        case "action": client.addStep(action: step["name"] as! String)
        case "setUser": FSL.setUser(step["id"] as! String, labels: labels)
        case "setLabels":
            let given = step["labels"] as! JSON
            FSL.setLabels(FSL.Labels(uniqueKeysWithValues: given.map { (FSL.LabelKey($0), $1 as? String) }))
        case "clearUser": FSL.clearUser()
        case "error":
            let type = step["type"] as! String
            guard let error = CaseErrors.byType[type] else { throw CaseFailure(reason: "the runner has no error of type \(type)") }
            for _ in 0..<times { FSL.error(step["message"] as! String, error, labels: labels) }
        case "warning":
            for _ in 0..<times { FSL.warning(step["message"] as! String, labels: labels) }
        case "feedback":
            var withThePlace: FSL.Labels = [:]
            if let taken = step["placeLabels"] as? String {
                guard let place = placeLabels[taken] else { throw CaseFailure(reason: "no labels were taken as \(taken)") }
                withThePlace = place
            }
            withThePlace.merge(labels) { _, given in given }
            let files = Dictionary(uniqueKeysWithValues: (step["files"] as? [String] ?? []).map { ($0, Data("content".utf8)) })
            for _ in 0..<times { FSL.sendFeedback(step["text"] as! String, labels: withThePlace, attachments: files) }
        case "offline": client.connectionChanged(isOnline: false)
        case "online": client.connectionChanged(isOnline: true)
        case "background": client.enteredBackground()
        case "foreground": client.enteredForeground()
        case "wait": break
        case "sends":
            outbox.works = step["work"] as! Bool
            outbox.refusal = step["refusal"] as? String
        case "restart":
            releaseId = step["releaseId"] as? String ?? releaseId
            launch()
        default:
            throw CaseFailure(reason: "the runner cannot play the step \(name) yet")
        }
        await client.settled()
    }

    private func playTraceStep(_ name: String, outcome: String, inTwoHalves: Bool) async throws {
        struct StepFailed: Error {}
        let thrown: (any Error)? = switch outcome {
        case "fails": StepFailed()
        case "cancelled": CancellationError()
        default: nil
        }
        let run = client.startTrace(named: "case")
        defer { run.end() }
        if inTwoHalves { return run.startStep(named: name).end(thrown) }
        do {
            try await run.step(named: name) { if let thrown { throw thrown } }
            if thrown != nil { throw CaseFailure(reason: "the step's error did not reach the caller") }
        } catch let failure as CaseFailure {
            throw failure
        } catch {
            if thrown.map({ type(of: $0) == type(of: error) }) != true { throw CaseFailure(reason: "the step's error changed") }
        }
    }
}

private struct Comparison {
    var mismatches: [String] = []
    private var idsByName: [String: String] = [:]
    private var entryIds: Set<String> = []

    mutating func field(_ entry: Int, _ name: String, _ expected: Any?, _ actual: Any?) {
        if (expected as? NSObject) == (actual as? NSObject) { return }
        mismatches.append("entry \(entry): \(name): expected \(expected ?? "nothing"), actual \(actual ?? "nothing")")
    }

    static func seconds(_ time: Any?) -> Any? {
        guard let text = time as? String else { return time }
        let format = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        guard text.hasSuffix("Z"), let date = try? format.parse(text) else { return "not an ISO 8601 UTC time: \(text)" }
        return date.timeIntervalSince(TestClock.sessionStart)
    }

    mutating func entry(_ number: Int, _ expected: JSON, _ sent: JSON) {
        for key in sent.keys where !["message", "severity", "labels", "jsonPayload", "timestamp"].contains(key) {
            field(number, key, nil, sent[key])
        }
        let jsonPayload = sent["jsonPayload"] as? JSON ?? [:]
        for key in jsonPayload.keys where !["breadcrumbs", "context", "error", "droppedEntries", "lastAnswer"].contains(key) {
            field(number, "jsonPayload.\(key)", nil, jsonPayload[key])
        }
        field(number, "severity", expected["severity"], sent["severity"])
        field(number, "message", expected["message"], sent["message"])
        labels(number, expected["labels"] as! JSON, sent["labels"] as! [String: String])

        let actualCrumbs = (jsonPayload["breadcrumbs"] as? [JSON] ?? []).map { crumb -> JSON in
            var relative = crumb
            let milliseconds = (relative.removeValue(forKey: "timestamp") as! NSNumber).doubleValue
            relative["atSeconds"] = milliseconds / 1000 - TestClock.sessionStart.timeIntervalSince1970
            return relative
        }
        let wantedCrumbs = expected["breadcrumbs"] as? [JSON] ?? []
        for index in 0..<max(wantedCrumbs.count, actualCrumbs.count) {
            field(
                number, "breadcrumbs[\(index)]",
                index < wantedCrumbs.count ? wantedCrumbs[index] : nil,
                index < actualCrumbs.count ? actualCrumbs[index] : nil
            )
        }
        field(number, "carriesError", expected["carriesError"] as? Bool ?? false, jsonPayload["error"] != nil)
        field(number, "timeSeconds", expected["timeSeconds"], Self.seconds(sent["timestamp"]))

        var report = jsonPayload["droppedEntries"] as? JSON
        if (expected["report"] as? JSON)?["lastAnswer"] != nil { report?["lastAnswer"] = jsonPayload["lastAnswer"] }
        field(number, "report", expected["report"], report)

        var context = jsonPayload["context"] as? JSON
        if var repeated = context?["repeat"] as? JSON {
            repeated["firstSeen"] = Self.seconds(repeated["firstSeen"])
            repeated["lastSeen"] = Self.seconds(repeated["lastSeen"])
            context?["repeat"] = repeated
        }
        field(number, "context", expected["repeat"].map { ["repeat": $0] }, context)
    }

    private mutating func labels(_ number: Int, _ expected: JSON, _ sent: [String: String]) {
        if let id = sent["clientEntryId"], !entryIds.contains(id) {
            entryIds.insert(id)
        } else {
            mismatches.append("entry \(number): labels.clientEntryId: expected an id of its own")
        }
        let platformLabels = ["clientEntryId", "platform", "browser", "routeSource", "deviceModel", "deviceKind", "osVersion"]
        for name in Set(expected.keys).union(sent.keys) where !platformLabels.contains(name) {
            let want = expected[name]
            if ["repeatKey", "repeatOf"].contains(name), let wanted = want as? String {
                id(number, "labels.\(name)", wanted, sent[name])
            } else {
                field(number, "labels.\(name)", want, ["firstSeen", "lastSeen"].contains(name) ? Self.seconds(sent[name]) : sent[name])
            }
        }
    }

    private mutating func id(_ number: Int, _ name: String, _ wanted: String, _ actual: String?) {
        guard let actual else {
            mismatches.append("entry \(number): \(name): expected the id \(wanted), actual nothing")
            return
        }
        if let bound = idsByName[wanted] {
            if bound != actual { mismatches.append("entry \(number): \(name): expected the id \(wanted) again") }
            return
        }
        if let other = idsByName.first(where: { $0.value == actual })?.key {
            mismatches.append("entry \(number): \(name): expected a new id \(wanted), actual the id \(other)")
        }
        idsByName[wanted] = actual
    }
}

private func encoded(_ payload: LogPayload) throws -> JSON {
    try JSONSerialization.jsonObject(with: JSONEncoder().encode(payload)) as! JSON
}

private func mismatches(playing found: JSON) async throws -> [String] {
    let setup = found["setup"] as! [String: String]
    let session = Session(appId: setup["appId"]!, releaseId: setup["releaseId"]!)
    for step in found["steps"] as! [JSON] {
        await session.moveClock(to: (step["atSeconds"] as! NSNumber).doubleValue)
        try await session.play(step)
    }

    let expected = (found["entries"] as! [JSON]).flatMap { entry -> [JSON] in
        var one = entry
        let times = (one.removeValue(forKey: "times") as? NSNumber)?.intValue ?? 1
        return Array(repeating: one, count: times)
    }
    let delivered = try session.outbox.delivered.map(encoded)
    var comparison = Comparison()
    for index in 0..<max(expected.count, delivered.count) {
        if index >= delivered.count {
            comparison.mismatches.append("entry \(index + 1): missing: \(expected[index]["message"]!)")
        } else if index >= expected.count {
            comparison.mismatches.append("entry \(index + 1): not expected: \(delivered[index]["message"]!)")
        } else {
            comparison.entry(index + 1, expected[index], delivered[index])
        }
    }

    var refusedIds = Set(session.outbox.refused.compactMap { $0.labels["clientEntryId"] })
    for (index, payload) in session.outbox.delivered.enumerated() {
        let wasRefused = refusedIds.remove(payload.labels["clientEntryId"]!) != nil
        comparison.field(index + 1, "refusedFirst", index < expected.count ? expected[index]["refusedFirst"] as? Bool ?? false : false, wasRefused)
    }
    refusedIds.subtract(session.outbox.refusedForGood)
    if !refusedIds.isEmpty { comparison.mismatches.append("an entry that failed was never delivered") }
    return comparison.mismatches
}

final class SharedCaseTests: XCTestCase {
    private func caseFiles() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: casesFolder.path())
            .filter { $0.hasSuffix(".json") }.sorted()
    }

    private func load(_ file: String) throws -> JSON {
        try CaseFormat.checkCase(JSONSerialization.jsonObject(with: Data(contentsOf: casesFolder.appending(path: file))))
    }

    func testTheSharedCases() async throws {
        let files = try caseFiles()
        XCTAssertFalse(files.isEmpty)
        for file in files {
            do {
                let found = try load(file)
                let wrong = try await mismatches(playing: found)
                XCTAssertTrue(wrong.isEmpty, "\(file): \(found["promise"]!)\n\(wrong.joined(separator: "\n"))")
            } catch let failure as CaseFailure {
                XCTFail("\(file): \(failure.reason)")
            }
        }
    }

    func testTheFormatCheckRefusesWhatItDoesNotKnow() throws {
        let good: JSON = ["promise": "p", "setup": ["appId": "a", "releaseId": "r"], "steps": [["atSeconds": 0, "do": "wait"]], "entries": [Any]()]
        XCTAssertNoThrow(try CaseFormat.checkCase(good))
        var unknownStep = good
        unknownStep["steps"] = [["atSeconds": 0, "do": "teleport"]]
        var unknownField = good
        unknownField["steps"] = [["atSeconds": 0, "do": "wait", "forever": true]]
        var unknownInEntry = good
        unknownInEntry["entries"] = [["severity": "ERROR", "message": "m", "labels": [String: String](), "colour": "red"]]
        for bad in [unknownStep, unknownField, unknownInEntry] {
            XCTAssertThrowsError(try CaseFormat.checkCase(bad))
        }
    }
}
