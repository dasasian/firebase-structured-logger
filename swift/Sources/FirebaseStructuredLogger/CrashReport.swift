import CryptoKit
import Foundation
import MetricKit

/// One frame of a call stack as MetricKit gives it. In a crash the frame at the top of the tree is
/// the one that was running and `subFrames` hold its callers. A freeze is a tree of samples the other
/// way round: it starts at the outermost caller and `subFrames` hold what each called.
struct ReportFrame: Sendable {
    let binary: String
    let uuid: UUID?
    let offset: UInt64?
    let samples: Int
    let subFrames: [ReportFrame]
}

/// One crash or freeze, the same from either of MetricKit's interfaces.
struct CrashReport: Sendable {
    enum Kind: Sendable {
        case crash
        case freeze(seconds: Double)
    }

    let kind: Kind
    let errorType: String
    /// `nil` where MetricKit does not say.
    let processId: Int32?
    let appVersion: String
    let appBuild: String
    /// The end of the report's time range.
    let end: Date
    /// The thread blamed, the frame that was running first, at most `NativeStack.linesKept` lines.
    let stackLines: [String]

    init(kind: Kind, errorType: String, processId: Int32?, appVersion: String, appBuild: String, end: Date, threadRoots: [ReportFrame]) {
        self.kind = kind
        self.errorType = errorType
        self.processId = processId.flatMap { $0 > 0 ? $0 : nil }
        self.appVersion = appVersion
        self.appBuild = appBuild
        self.end = end
        stackLines = Self.lines(of: threadRoots, kind: kind)
    }

    var isFreeze: Bool {
        if case .freeze = kind { true } else { false }
    }

    /// The message of the entry, which is fixed.
    var message: String {
        switch kind {
        case .crash: "The app crashed"
        case .freeze(let seconds): "The app froze for \(seconds.formatted(.number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US_POSIX")))) s"
        }
    }

    var shortDescription: String {
        switch kind {
        case .crash: "crash"
        case .freeze: "freeze"
        }
    }

    /// The error and one place, as JavaScript writes a stack: the first line of the call stack that
    /// is in the app's own binary, or the first line where none is.
    func stack(appBinary: String) -> String {
        let firstLine = "\(errorType): \(shortDescription)"
        let ownNames = [appBinary, "\(appBinary).debug.dylib"]
        let lines = stackLines.map(Self.parts)
        guard let place = lines.first(where: { ownNames.contains($0.binary) }) ?? lines.first else { return firstLine }
        let binary = place.binary.replacing(" ", with: "_")
        return "\(firstLine)\n    at \(binary)+\(place.offset) (\(binary):1:1)"
    }

    static func errorType(exceptionName: String?, exceptionType: Int?, signal: Int?) -> String {
        if let exceptionName, !exceptionName.isEmpty { return exceptionName }
        if let exceptionType { return machExceptionNames[exceptionType] ?? "exception \(exceptionType)" }
        if let signal { return signalNames[signal] ?? "signal \(signal)" }
        return "Crash"
    }

    /// The same for the same reports, so that one given twice is known.
    static func fingerprint(of reports: [CrashReport]) -> String {
        let text = reports.map { report in
            [
                report.message, report.errorType, String(describing: report.processId), report.appVersion, report.appBuild,
                String(report.end.millisecondsSince1970),
            ].joined(separator: "\n") + report.stackLines.joined(separator: "\n")
        }.joined(separator: "\n\n")
        return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func lines(of roots: [ReportFrame], kind: Kind) -> [String] {
        var path: [ReportFrame] = []
        var next = roots.max { $0.samples < $1.samples }
        while let frame = next {
            path.append(frame)
            next = frame.subFrames.max { $0.samples < $1.samples }
        }
        if case .freeze = kind { path.reverse() }
        return path.enumerated().compactMap { depth, frame in
            guard let uuid = frame.uuid, let offset = frame.offset else { return nil }
            return "\(frame.binary) \(uuid.uuidString) 0x\(String(offset, radix: 16))" + (depth == 0 ? " pc" : "")
        }
        .prefix(NativeStack.linesKept)
        .map { $0 }
    }

    private static func parts(of line: String) -> (binary: String, offset: String) {
        var words = line.split(separator: " ")
        if words.last == "pc" { words.removeLast() }
        let offset = words.removeLast()
        words.removeLast()
        return (words.joined(separator: " "), String(offset))
    }

    private static let machExceptionNames = [
        1: "EXC_BAD_ACCESS", 2: "EXC_BAD_INSTRUCTION", 3: "EXC_ARITHMETIC", 4: "EXC_EMULATION", 5: "EXC_SOFTWARE",
        6: "EXC_BREAKPOINT", 7: "EXC_SYSCALL", 8: "EXC_MACH_SYSCALL", 9: "EXC_RPC_ALERT", 10: "EXC_CRASH",
        11: "EXC_RESOURCE", 12: "EXC_GUARD", 13: "EXC_CORPSE_NOTIFY",
    ]

    private static let signalNames = [
        4: "SIGILL", 5: "SIGTRAP", 6: "SIGABRT", 8: "SIGFPE", 9: "SIGKILL", 10: "SIGBUS", 11: "SIGSEGV", 12: "SIGSYS",
    ]
}

/// What MetricKit before iOS 27 gives: `MXCrashDiagnostic` and `MXHangDiagnostic`.
extension CrashReport {
    static func all(in payload: MXDiagnosticPayload) -> [CrashReport] {
        let end = payload.timeStampEnd
        let crashes = (payload.crashDiagnostics ?? []).map { CrashReport(crash: $0, end: end) }
        let freezes = (payload.hangDiagnostics ?? []).map { CrashReport(hang: $0, end: end) }
        return crashes + freezes
    }

    init(crash: MXCrashDiagnostic, end: Date) {
        self.init(
            kind: .crash,
            errorType: Self.errorType(
                exceptionName: crash.exceptionReason?.exceptionName,
                exceptionType: crash.exceptionType?.intValue,
                signal: crash.signal?.intValue
            ),
            processId: crash.metaData.pid,
            appVersion: crash.applicationVersion,
            appBuild: crash.metaData.applicationBuildVersion,
            end: end,
            threadRoots: Self.blamedThreadRoots(in: crash.callStackTree.jsonRepresentation())
        )
    }

    init(hang: MXHangDiagnostic, end: Date) {
        self.init(
            kind: .freeze(seconds: hang.hangDuration.converted(to: .seconds).value),
            errorType: "Hang",
            processId: hang.metaData.pid,
            appVersion: hang.applicationVersion,
            appBuild: hang.metaData.applicationBuildVersion,
            end: end,
            threadRoots: Self.blamedThreadRoots(in: hang.callStackTree.jsonRepresentation())
        )
    }

    /// The roots of the thread blamed in an `MXCallStackTree`'s JSON, or of the first thread where
    /// none is. MetricKit writes no JSON at all for a stack of 255 frames or more.
    static func blamedThreadRoots(in json: Data) -> [ReportFrame] {
        let tree = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any]
        let threads = tree?["callStacks"] as? [[String: Any]] ?? []
        let blamed = threads.first { $0["threadAttributed"] as? Bool == true } ?? threads.first
        return (blamed?["callStackRootFrames"] as? [[String: Any]] ?? []).map(frame(from:))
    }

    private static func frame(from json: [String: Any]) -> ReportFrame {
        ReportFrame(
            binary: json["binaryName"] as? String ?? "?",
            uuid: (json["binaryUUID"] as? String).flatMap(UUID.init(uuidString:)),
            offset: (json["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value,
            samples: (json["sampleCount"] as? NSNumber)?.intValue ?? 0,
            subFrames: (json["subFrames"] as? [[String: Any]] ?? []).map(frame(from:))
        )
    }
}

#if canImport(StateReporting)
/// What MetricKit gives from iOS 27: `DiagnosticReport`.
@available(iOS 27.0, macOS 27.0, *)
extension CrashReport {
    init?(_ report: DiagnosticReport) {
        let kind: Kind
        let errorType: String
        let tree: CallStackTree
        switch report.result {
        case .crash(let crash):
            kind = .crash
            errorType = Self.errorType(exceptionName: crash.exceptionReason?.exceptionName, exceptionType: crash.exceptionType, signal: crash.signal)
            tree = crash.callStackTree
        case .hang(let hang):
            kind = .freeze(seconds: hang.hangDuration.converted(to: .seconds).value)
            errorType = "Hang"
            tree = hang.callStackTree
        default:
            return nil
        }
        let blamed = tree.callStackThreads.first { $0.threadAttributed == true } ?? tree.callStackThreads.first
        self.init(
            kind: kind,
            errorType: errorType,
            processId: report.environment.pid,
            appVersion: report.environment.applicationVersion,
            appBuild: report.environment.applicationBuildVersion,
            end: report.timeRange.end,
            threadRoots: (blamed?.rootFrames ?? []).map { Self.frame(from: $0, in: tree) }
        )
    }

    private static func frame(from frame: CallStackFrame, in tree: CallStackTree) -> ReportFrame {
        ReportFrame(
            binary: frame.binaryName(from: tree) ?? "?",
            uuid: frame.binaryUUID,
            offset: frame.offsetIntoBinaryTextSegment,
            samples: frame.sampleCount ?? 0,
            subFrames: frame.subFrames.map { Self.frame(from: $0, in: tree) }
        )
    }
}
#endif
