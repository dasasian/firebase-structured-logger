import Foundation
import MetricKit

@MainActor
private func receive(_ reports: [Data], source: ReportSource) {
    for report in reports {
        RecordStore.shared.receiveReport(report, source: source)
    }
}

/// Listens on both MetricKit APIs: `MXMetricManager` is what iOS 17 has, `MetricManager` is
/// what replaces it from iOS 27.
final class ReportReceiver: NSObject, MXMetricManagerSubscriber {
    @MainActor
    func start() {
        MXMetricManager.shared.add(self)
        receive(MXMetricManager.shared.pastDiagnosticPayloads.map { $0.jsonRepresentation() }, source: .past)
        if #available(iOS 27.0, *) {
            Task { await listenWithTheNewAPI() }
        }
    }

    nonisolated func didReceive(_ payloads: [MXDiagnosticPayload]) {
        let reports = payloads.map { $0.jsonRepresentation() }
        Task { @MainActor in receive(reports, source: .delivered) }
    }

    @available(iOS 27.0, *)
    @MainActor
    private func listenWithTheNewAPI() async {
        let manager = MetricManager()
        for await report in manager.diagnosticReports {
            do {
                RecordStore.shared.receiveReport(try JSONEncoder().encode(report), source: .newAPI)
            } catch {
                RecordStore.shared.note("Could not encode a report: \(error.localizedDescription)")
            }
            if let payload = payload(for: report) {
                RecordStore.shared.log(payload)
            }
        }
    }

    @available(iOS 27.0, *)
    @MainActor
    private func payload(for report: DiagnosticReport) -> LogPayload? {
        let kind: String
        let tree: CallStackTree
        let description: String?
        switch report.result {
        case .crash(let crash):
            (kind, tree, description) = ("crash", crash.callStackTree, crash.terminationReason.map { "\($0)" })
        case .hang(let hang):
            (kind, tree, description) = ("hang", hang.callStackTree, hang.hangDuration.description)
        default:
            return nil
        }
        let attributed = tree.callStackThreads.filter { $0.threadAttributed == true }
        let threads = attributed.isEmpty ? Array(tree.callStackThreads) : attributed
        return reportPayload(
            kind: kind,
            roots: threads.flatMap { $0.rootFrames.map { frame(from: $0, in: tree) } },
            description: description,
            release: "\(report.environment.applicationVersion)+\(report.environment.applicationBuildVersion)",
            from: report.timeRange.start.ISO8601Format(),
            until: report.timeRange.end.ISO8601Format()
        )
    }

    @available(iOS 27.0, *)
    private func frame(from frame: CallStackFrame, in tree: CallStackTree) -> ReportFrame {
        ReportFrame(
            binary: frame.binaryName(from: tree),
            uuid: frame.binaryUUID,
            address: frame.address,
            offsetField: frame.offsetIntoBinaryTextSegment,
            samples: frame.sampleCount,
            subFrames: frame.subFrames.map { self.frame(from: $0, in: tree) }
        )
    }
}
