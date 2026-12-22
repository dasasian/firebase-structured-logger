import Foundation

private let smallestPageSize: UInt64 = 4096
private let pathsKeptFromOneStack = 5

/// One frame of a MetricKit call stack tree, from either of its two APIs. The first level is
/// taken to be where the thread was, and `subFrames` its callers.
struct ReportFrame {
    var binary: String?
    var uuid: UUID?
    var address: UInt64?
    var offsetField: UInt64?
    var samples: Int?
    var subFrames: [ReportFrame]
}

/// MetricKit documents `offsetIntoBinaryTextSegment` as the offset from the binary's start.
/// A binary starts on a page, so `address - field` must be a page boundary; reports exist
/// where the field holds that start instead, and then the offset is the difference.
func offsetInBinary(address: UInt64?, field: UInt64) -> (offset: UInt64, rule: String) {
    guard let address, address >= field else { return (field, "not checked: no usable address") }
    if (address - field) % smallestPageSize == 0 { return (field, "the field is the offset") }
    if field % smallestPageSize == 0 { return (address - field, "the field is the load address") }
    return (field, "not checked: neither reading fits a page boundary")
}

/// The stack as `StackLine` text, the most sampled paths first, a blank line between paths.
/// Frames with no UUID or offset cannot be looked up and are left out.
func stackText(of roots: [ReportFrame]) -> (text: String, offsetRules: Set<String>) {
    var rules = Set<String>()
    var paths: [(samples: Int, lines: [String])] = []
    func walk(_ frame: ReportFrame, _ above: [String]) {
        var lines = above
        if let uuid = frame.uuid, let field = frame.offsetField {
            let found = offsetInBinary(address: frame.address, field: field)
            rules.insert(found.rule)
            lines.append(StackLine(
                binary: frame.binary ?? "?",
                uuid: uuid,
                offset: found.offset,
                isRunningInstruction: above.isEmpty
            ).text)
        }
        if frame.subFrames.isEmpty {
            paths.append((frame.samples ?? 0, lines))
        }
        for next in frame.subFrames { walk(next, lines) }
    }
    for root in roots { walk(root, []) }
    let text = paths.sorted { $0.samples > $1.samples }
        .prefix(pathsKeptFromOneStack)
        .map { $0.lines.joined(separator: "\n") }
        .joined(separator: "\n\n")
    return (text, rules)
}

private func frame(from json: [String: Any]) -> ReportFrame {
    ReportFrame(
        binary: json["binaryName"] as? String,
        uuid: (json["binaryUUID"] as? String).flatMap(UUID.init(uuidString:)),
        address: (json["address"] as? NSNumber)?.uint64Value,
        offsetField: (json["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value,
        samples: (json["sampleCount"] as? NSNumber)?.intValue,
        subFrames: (json["subFrames"] as? [[String: Any]] ?? []).map(frame(from:))
    )
}

/// The entries to send for one `MXDiagnosticPayload`, read from its JSON.
@MainActor
func reportPayloads(in data: Data) -> [LogPayload] {
    guard let report = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
    let kinds = [("crashDiagnostics", "crash"), ("hangDiagnostics", "hang")]
    return kinds.flatMap { key, kind in
        (report[key] as? [[String: Any]] ?? []).map { diagnostic in
            let tree = diagnostic["callStackTree"] as? [String: Any]
            let stacks = tree?["callStacks"] as? [[String: Any]] ?? []
            let attributed = stacks.filter { $0["threadAttributed"] as? Bool == true }
            let roots = (attributed.isEmpty ? stacks : attributed)
                .flatMap { $0["callStackRootFrames"] as? [[String: Any]] ?? [] }
                .map(frame(from:))
            let meta = diagnostic["diagnosticMetaData"] as? [String: Any]
            return reportPayload(
                kind: kind,
                roots: roots,
                description: (meta?["terminationReason"] ?? meta?["hangDuration"]) as? String,
                release: (meta?["appVersion"] as? String).map { "\($0)+\(meta?["appBuildVersion"] as? String ?? "?")" },
                from: report["timeStampBegin"] as? String,
                until: report["timeStampEnd"] as? String
            )
        }
    }
}

@MainActor
func reportPayload(
    kind: String,
    roots: [ReportFrame],
    description: String?,
    release: String?,
    from: String?,
    until: String?
) -> LogPayload {
    let stack = stackText(of: roots)
    var labels = deviceLabels(errorType: kind)
    labels["releaseId"] = release ?? labels["releaseId"]
    labels["sentLate"] = "true"
    return LogPayload(
        message: "smoke: \(kind) report from MetricKit",
        labels: labels,
        jsonPayload: JSONPayload(
            error: ErrorDetail(message: description ?? kind, stack: stack.text, name: kind),
            context: Context(
                reportedFrom: from,
                reportedUntil: until,
                offsetRule: stack.offsetRules.sorted().joined(separator: "; ")
            )
        )
    )
}
