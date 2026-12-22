@testable import FirebaseStructuredLogger
import Foundation
import XCTest

enum SaveError: Error { case diskFull, tooBig(name: String), status(Int), network(URLError) }
private enum PrivateError: Error { case hidden, holding(secret: String) }
enum SelfPrintingError: Error, CustomStringConvertible {
    case plain, value(String)
    var description: String { "SECRET printed by the app" }
}
enum DebugPrintingError: Error, CustomDebugStringConvertible {
    case plain
    var debugDescription: String { "SECRET printed by the app" }
}
enum SelfReflectingError: Error, CustomReflectable {
    case one(String)
    var customMirror: Mirror { Mirror(self, children: ["SECRET": 1], displayStyle: .enum) }
}
struct PlainStructError: Error { var detail = "SECRET" }
final class PlainClassError: Error {}
struct SentenceError: LocalizedError { var errorDescription: String? { "Not allowed.\nAsk the owner.\r\nThen try again." } }
struct WrappingError: Error, CustomNSError {
    let underlying: any Error
    var errorUserInfo: [String: Any] { [NSUnderlyingErrorKey: underlying] }
}

final class ErrorNamingTests: XCTestCase {
    private func assertType(_ error: any Error, _ expected: String, line: UInt = #line) {
        XCTAssertEqual(ErrorDescribing.errorType(of: error), expected, line: line)
    }

    func testEnumCasesAreNamedByTypeAndCaseWithoutValues() {
        assertType(SaveError.diskFull, "SaveError.diskFull")
        assertType(SaveError.tooBig(name: "Ann"), "SaveError.tooBig")
        assertType(SaveError.status(500), "SaveError.status")
        assertType(PrivateError.hidden, "PrivateError.hidden")
        assertType(PrivateError.holding(secret: "Ann"), "PrivateError.holding")
    }

    func testAnEnumThatPrintsItselfLeaksNothing() {
        assertType(SelfPrintingError.plain, "SelfPrintingError")
        assertType(SelfPrintingError.value("Ann"), "SelfPrintingError.value")
        assertType(DebugPrintingError.plain, "DebugPrintingError")
        assertType(SelfReflectingError.one("Ann"), "SelfReflectingError")
    }

    func testStructsAndClassesAreNamedByType() {
        assertType(PlainStructError(), "PlainStructError")
        assertType(PlainClassError(), "PlainClassError")
        assertType(CancellationError(), "CancellationError")
    }

    func testNetworkErrorsAreNamedInWords() {
        assertType(URLError(.timedOut), "URLError.timedOut")
        assertType(URLError(.notConnectedToInternet), "URLError.notConnectedToInternet")
        assertType(NSError(domain: NSURLErrorDomain, code: -1009), "URLError.notConnectedToInternet")
        assertType(NSError(domain: NSURLErrorDomain, code: -4242), "NSURLErrorDomain -4242")
    }

    func testOtherNSErrorsGiveDomainAndCode() {
        assertType(CocoaError(.fileNoSuchFile), "NSCocoaErrorDomain 4")
        assertType(NSError(domain: "com.example.store", code: 7), "com.example.store 7")
        assertType(POSIXError(.EPERM), "NSPOSIXErrorDomain 1")
    }

    func testASwiftErrorThatWentThroughNSErrorKeepsItsSwiftName() {
        assertType(SaveError.diskFull as NSError, "SaveError.diskFull")
        assertType(PrivateError.hidden as NSError, "PrivateError.hidden")
    }

    func testDecodingError() {
        do {
            _ = try JSONDecoder().decode([String: Int].self, from: Data(#"{"a":"b"}"#.utf8))
            XCTFail("decoded")
        } catch {
            assertType(error, "DecodingError.typeMismatch")
        }
    }

    func testTheDescriptionIsTheLocalizedOneOrTheType() {
        XCTAssertEqual(ErrorDescribing.description(of: SentenceError()), "Not allowed.\nAsk the owner.\r\nThen try again.")
        XCTAssertEqual(ErrorDescribing.description(of: SaveError.tooBig(name: "Ann")), "SaveError.tooBig")
        XCTAssertEqual(ErrorDescribing.description(of: NSError(domain: "com.example.store", code: 7)), "com.example.store 7")
    }

    func testTheCauseIsTheUnderlyingError() {
        XCTAssertEqual(ErrorDescribing.cause(of: WrappingError(underlying: SaveError.tooBig(name: "Ann"))), "SaveError.tooBig: SaveError.tooBig")
        XCTAssertNil(ErrorDescribing.cause(of: SaveError.diskFull))
    }

    func testEveryNameInTheURLTableIsDistinct() {
        let names = ErrorDescribing.urlErrorNames.values
        XCTAssertEqual(Set(names).count, names.count)
    }
}

private struct DraftStore {
    let title: String

    init(title: String) {
        self.title = title
        FSL.error("made", PlainStructError())
    }

    func restoreDraft() { FSL.error("restore", PlainStructError()) }
    func save(_ text: String, to folder: String) { FSL.error("save", PlainStructError()) }
    func inAClosure() { [1].forEach { _ in FSL.error("closure", PlainStructError()) } }
    var total: Int {
        FSL.error("property", PlainStructError())
        return 0
    }
    subscript(_ index: Int) -> Int {
        FSL.error("subscript", PlainStructError())
        return index
    }
    static func + (left: DraftStore, right: DraftStore) -> Int {
        FSL.error("operator", PlainStructError())
        return 0
    }
}

@inline(never)
private func logFromAFreeFunction<T>(generic value: T) { FSL.error("free", SentenceError()) }

final class ErrorStackTests: FSLTestCase {
    func testTheStackIsOneLineForTheErrorAndOneForThePlace() async throws {
        configure()
        let line = #line; FSL.error("sign-out failed", SentenceError())
        let entries = await sent()
        let error = try XCTUnwrap(entries.first?.error)
        XCTAssertEqual(
            error.stack,
            "SentenceError: Not allowed. Ask the owner. Then try again.\n    at ErrorTests.testTheStackIsOneLineForTheErrorAndOneForThePlace (FirebaseStructuredLoggerTests/ErrorTests.swift:\(line):1)"
        )
        XCTAssertEqual(error.message, "Not allowed.\nAsk the owner.\r\nThen try again.")
        XCTAssertEqual(error.name, "SentenceError")
    }

    func testTheFunctionHasNoBracketsInEveryKindOfPlace() async {
        configure()
        let store = DraftStore(title: "a")
        store.restoreDraft()
        store.save("x", to: "y")
        store.inAClosure()
        _ = store.total
        _ = store[1]
        _ = store + store
        logFromAFreeFunction(generic: 1)

        let places = await sent().map { payload in
            let frame = payload.error?.stack.components(separatedBy: "\n    at ").last ?? ""
            return "\(payload.message) \(frame.prefix { $0 != " " })"
        }
        XCTAssertEqual(places, [
            "made ErrorTests.init",
            "restore ErrorTests.restoreDraft",
            "save ErrorTests.save",
            "closure ErrorTests.inAClosure",
            "property ErrorTests.total",
            "subscript ErrorTests.subscript",
            "operator ErrorTests.+",
            "free ErrorTests.logFromAFreeFunction",
        ])
    }

    func testAnErrorWithoutAnErrorIsNamedAsOnTheWeb() async throws {
        configure()
        FSL.error("upload failed")
        let entries = await sent()
        let payload = try XCTUnwrap(entries.first)
        XCTAssertEqual(payload.labels["errorType"], "Error")
        XCTAssertEqual(payload.error?.message, "upload failed")
        XCTAssertTrue(payload.error?.stack.hasPrefix("Error: upload failed\n    at ") == true)
    }

    func testTheNativeStackStartsWhereTheAppLogged() async throws {
        configure()
        logFromAFreeFunction(generic: 1)
        let entries = await sent()
        let payload = try XCTUnwrap(entries.first)
        let lines = try XCTUnwrap(payload.error?.nativeStack).components(separatedBy: "\n")
        XCTAssertLessThanOrEqual(lines.count, 100)
        for line in lines {
            XCTAssertNotNil(line.wholeMatch(of: /.+ [0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12} 0x[0-9a-f]+/), line)
        }
        XCTAssertEqual(lines[0].split(separator: " ").first, "FirebaseStructuredLoggerTests")
        let symbol = try symbolOfACall(at: lines[0])
        XCTAssertTrue(symbol.contains("logFromAFreeFunction"), "the first line is not where the app logged: \(symbol)")
    }

    private func symbolOfACall(at line: String) throws -> String {
        var image = Dl_info()
        let here = try XCTUnwrap(UnsafeRawPointer(bitPattern: Thread.callStackReturnAddresses[0].uintValue))
        XCTAssertNotEqual(dladdr(here, &image), 0)
        let offset = try XCTUnwrap(Int(line.split(separator: " ")[2].dropFirst(2), radix: 16))
        var caller = Dl_info()
        XCTAssertNotEqual(dladdr(UnsafeRawPointer(try XCTUnwrap(image.dli_fbase)).advanced(by: offset - 1), &caller), 0)
        return String(cString: try XCTUnwrap(caller.dli_sname))
    }

    func testAnEndlessRecursionIsCutAtAHundredLines() {
        let address = Thread.callStackReturnAddresses[0]
        let text = NativeStack.text(returnAddresses: Array(repeating: address, count: 500))
        XCTAssertEqual(text.components(separatedBy: "\n").count, 100)
    }
}
