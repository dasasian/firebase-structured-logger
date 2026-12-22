import Foundation

enum CaseError: Error { case plain, other, numbered(Int) }
struct Wrapper: Error { let cause: any Error }
struct Profile: Decodable { let name: String }

func address(of error: any Error) -> UInt {
    UInt(bitPattern: unsafeBitCast(error as any Error, to: UnsafeRawPointer.self))
}

/// The names of the functions in the thrown stack that are this program's own, innermost first.
func thrownNames(_ error: any Error) -> [String] {
    var frames = [UnsafeMutableRawPointer?](repeating: nil, count: 48)
    let box = unsafeBitCast(error as any Error, to: UnsafeRawPointer.self)
    let count = fslThrownStack(box, &frames, frames.count)
    return frames.prefix(count).compactMap { frame in
        var image = Dl_info()
        guard let frame, dladdr(frame - 1, &image) != 0, let symbol = image.dli_sname,
              String(cString: image.dli_fname).hasSuffix("/cases")
        else { return nil }
        return String(cString: symbol)
    }
}

/// `right` when the thrower is in the first two names, which allows for a decoder's own `init`.
func verdict(_ error: any Error, _ thrower: String) -> String {
    let names = thrownNames(error)
    if names.isEmpty { return "none" }
    return names.prefix(2).contains { $0.contains(thrower) } ? "right" : "wrong"
}

@MainActor var mismatches = 0

@MainActor
func check(_ name: String, _ result: String, is expected: String) {
    if result != expected { mismatches += 1 }
    print("\(result == expected ? "ok  " : "FAIL") \(name): \(result)")
}

func caught(_ body: () throws -> Void) -> any Error {
    do { try body() } catch { return error }
    fatalError("the case did not throw")
}

func caughtAsync(_ body: () async throws -> Void) async -> any Error {
    do { try await body() } catch { return error }
    fatalError("the case did not throw")
}

/// Each body passes its own number on, so the compiler cannot make the functions one.
@inline(never) func keep(_ number: Int) { if number == -1 { print(number) } }
@inline(never) func throwerA() throws { keep(1); throw CaseError.plain }
@inline(never) func throwerB() throws { keep(2); keep(20); throw CaseError.other }
@inline(never) func numbered0(_ i: Int) throws { keep(3); throw CaseError.numbered(i) }
@inline(never) func numbered1(_ i: Int) throws { keep(4); throw CaseError.numbered(i &+ 1) }
@inline(never) func numbered2(_ i: Int) throws { keep(5); throw CaseError.numbered(i &+ 2) }
@inline(never) func numbered3(_ i: Int) throws { keep(6); throw CaseError.numbered(i &+ 3) }
let numberedThrowers: [@Sendable (Int) throws -> Void] = [
    { try numbered0($0) }, { try numbered1($0) }, { try numbered2($0) }, { try numbered3($0) },
]

let sharedError = NSError(domain: "shared", code: 1)
let cachedError = NSError(domain: "cached", code: 1)
@inline(never) func sharedFirstSite() throws { keep(7); throw sharedError }
@inline(never) func sharedSecondSite() throws { keep(8); throw sharedError }
@inline(never) func newNSError() throws { keep(9); throw NSError(domain: "new", code: 2) }
@inline(never) func typedThrower() throws(CaseError) { keep(10); throw .other }
@inline(never) func wrapping() throws { do { try throwerA() } catch { keep(11); throw Wrapper(cause: error) } }
@inline(never) func throwAgain(_ error: any Error) throws { keep(12); throw error }
@inline(never) func catchAndRethrow() throws { do { try throwerA() } catch { keep(13); throw error } }
@inline(never) func callsCatchAndRethrow() throws { try catchAndRethrow(); keep(14) }

@inline(never) func cachedDeeper() throws { keep(15); throw cachedError }
@inline(never) func cachedByCaller(deeper: Bool) throws {
    if deeper { try cachedDeeper() }
    keep(16)
    throw cachedError
}

@inline(never) func asyncThrower() async throws {
    try await Task.sleep(for: .milliseconds(5))
    throw CaseError.plain
}
@inline(never) func asyncCatchAndRethrow() async throws {
    do { try await asyncThrower() } catch { keep(17); throw error }
}
@inline(never) func throughTaskValue() async throws { try await Task { try await asyncThrower() }.value }
@inline(never) func throughAsyncLet() async throws { async let result: Void = asyncThrower(); try await result }
@inline(never) func throughGroupWaitForAll() async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
        group.addTask { try await asyncThrower() }
        try await group.waitForAll()
    }
}
@inline(never) func throughGroupNext() async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
        group.addTask { try await asyncThrower() }
        while try await group.next() != nil {}
    }
}
@inline(never) func throughContinuation() async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
        continuation.resume(throwing: CaseError.plain)
    }
}
@inline(never) func throughResult() throws { try Result<Void, any Error>(catching: { try throwerA() }).get() }
@inline(never) func realURLSession() async throws {
    _ = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:9/")!)
}
@inline(never) func realJSONDecoder() throws { _ = try JSONDecoder().decode(Profile.self, from: Data("{}".utf8)) }
@inline(never) func realFileManager() throws { try FileManager.default.removeItem(atPath: "/nothing/here") }

/// Stands for a button tap, whose stack is tens of frames before the app's first line.
@inline(never) func below(_ frames: Int, _ body: () throws -> Void) rethrows {
    if frames == 0 { try body() } else { try below(frames - 1, body) }
    keep(frames)
}

@MainActor
func manyThreads() async -> [String: Int] {
    await withTaskGroup(of: [String].self) { group in
        for task in 0..<64 {
            group.addTask {
                var results: [String] = []
                var held: [(any Error, Int)] = []
                for i in 0..<2000 {
                    let which = (task + i) % 4
                    let error = caught { try numberedThrowers[which](i) }
                    if i % 3 == 0 { held.append((error, which)) } else { results.append(verdict(error, "numbered\(which)")) }
                    if i % 100 == 0 { await Task.yield() }
                }
                return results + held.map { verdict($0.0, "numbered\($0.1)") }
            }
        }
        var tally: [String: Int] = [:]
        for await results in group { for result in results { tally[result, default: 0] += 1 } }
        return tally
    }
}

@main
struct Cases {
    @MainActor
    static func main() async {
        installOtherHandler()
        precondition(fslInstallThrowHook(), "no throw handler slot in this runtime")
        fslSetThrowHookEnabled(true)

        check("own enum", verdict(caught(throwerA), "throwerA"), is: "right")
        check("a handler installed before is still called", "\(otherHandlerCalls() > 0)", is: "true")
        check("128,000 throws on many threads", "\(await manyThreads())", is: "[\"right\": 128000]")

        var sameAddress = 0, gotAStack = 0
        for i in 0..<200_000 {
            let freed = address(of: caught(throwerA))
            let neverThrown: any Error = i % 2 == 0 ? CaseError.plain : NSError(domain: "r", code: 0)
            if address(of: neverThrown) == freed { sameAddress += 1 }
            if !thrownNames(neverThrown).isEmpty { gotAStack += 1 }
        }
        check("never thrown, at a just-freed address (\(sameAddress) times), with a stack", "\(gotAStack)", is: "0")

        check("typed throw", verdict(caught { try typedThrower() }, "typedThrower"), is: "none")
        let first = caught(throwerA), second = caught(throwerB)
        check("payload-less enum, first of two", verdict(first, "throwerA"), is: "right")
        check("payload-less enum, second of two", verdict(second, "throwerB"), is: "right")
        check("same enum case, never thrown", verdict(CaseError.plain, "throwerA"), is: "none")
        check("new NSError thrown", verdict(caught(newNSError), "newNSError"), is: "right")
        check("NSError never thrown", verdict(NSError(domain: "new", code: 2), "newNSError"), is: "none")
        check("shared NSError, first site", verdict(caught(sharedFirstSite), "sharedFirstSite"), is: "right")
        check("shared NSError, another site", verdict(caught(sharedSecondSite), "sharedSecondSite"), is: "none")
        let wrapper = caught(wrapping)
        check("wrapped: the wrapper", verdict(wrapper, "wrapping"), is: "right")
        check("wrapped: its cause", verdict((wrapper as! Wrapper).cause, "throwerA"), is: "right")

        let old = caught(throwerA)
        for _ in 0..<10_000 { _ = caught(throwerB) }
        check("10,000 handled throws between", verdict(old, "throwerA"), is: "right")
        check("stored, then thrown again from elsewhere", verdict(caught { try throwAgain(old) }, "throwerA"), is: "none")
        let stored = caught(throwerA)
        check("stored, read from another task", await Task.detached { verdict(stored, "throwerA") }.value, is: "right")
        if let typed = caught(throwerA) as? CaseError {
            check("cast to its own type first", verdict(typed, "throwerA"), is: "none")
        }
        check("bridged to NSError first", verdict(caught(throwerA) as NSError, "throwerA"), is: "right")
        check("caught and rethrown", verdict(caught(callsCatchAndRethrow), "throwerA"), is: "right")
        check("caught and rethrown, async", verdict(await caughtAsync(asyncCatchAndRethrow), "asyncThrower"), is: "right")

        var cached: [any Error] = []
        for call in 0..<CommandLine.arguments.count + 1 {
            cached.append(caught { try cachedByCaller(deeper: call == 0) })
        }
        check(
            "KNOWN LIMIT: a reused object, thrown again by a caller on its first path, keeps the first stack",
            "\(thrownNames(cached[1]).first != thrownNames(cached[0]).first ? "its own" : "the first")", is: "the first"
        )

        check("Task.value", verdict(await caughtAsync(throughTaskValue), "asyncThrower"), is: "right")
        check("async let", verdict(await caughtAsync(throughAsyncLet), "asyncThrower"), is: "right")
        check("task group, waitForAll", verdict(await caughtAsync(throughGroupWaitForAll), "asyncThrower"), is: "none")
        check("task group, next", verdict(await caughtAsync(throughGroupNext), "asyncThrower"), is: "right")
        check("continuation resume(throwing:)", verdict(await caughtAsync(throughContinuation), "throughContinuation"), is: "right")
        check("Result.get", verdict(caught(throughResult), "throwerA"), is: "right")
        check("URLSession", verdict(await caughtAsync(realURLSession), "realURLSession"), is: "right")
        check("JSONDecoder", verdict(caught(realJSONDecoder), "realJSONDecoder"), is: "right")
        check("FileManager", verdict(caught(realFileManager), "realFileManager"), is: "right")
        check("FileManager, 60 frames down", verdict(caught { try below(60, realFileManager) }, "realFileManager"), is: "right")
        check(
            "KNOWN LIMIT: FileManager, more frames down than the record holds",
            verdict(caught { try below(200, realFileManager) }, "realFileManager"), is: "none"
        )

        fslSetThrowHookEnabled(false)
        check("switch off", verdict(old, "throwerA"), is: "none")
        exit(mismatches == 0 ? 0 : 1)
    }
}
