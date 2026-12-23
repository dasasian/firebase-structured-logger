import Foundation
import MetricKit

/// Hears crashes and freezes from the one interface of this version of iOS. Both at once would give
/// each crash twice. fsl installs no crash handler: MetricKit reports from outside the app, so a
/// crash reporter the app has beside fsl keeps its own.
final class CrashReportListener: NSObject, Sendable {
    enum Interface {
        case metricManager
        case mxMetricManager
    }

    static var interfaceOfThisSystem: Interface {
        #if canImport(StateReporting)
        if #available(iOS 27.0, macOS 27.0, *) { return .metricManager }
        #endif
        return .mxMetricManager
    }

    private let receive: @Sendable ([CrashReport]) -> Void

    init(_ receive: @escaping @Sendable ([CrashReport]) -> Void) {
        self.receive = receive
    }

    func start() {
        #if canImport(StateReporting)
        if #available(iOS 27.0, macOS 27.0, *), Self.interfaceOfThisSystem == .metricManager {
            listenToMetricManager()
            return
        }
        #endif
        MXMetricManager.shared.add(self)
        didReceive(MXMetricManager.shared.pastDiagnosticPayloads)
    }

    #if canImport(StateReporting)
    @available(iOS 27.0, macOS 27.0, *)
    private func listenToMetricManager() {
        let receive = receive
        let manager = MetricManager()
        Task.detached(priority: .utility) {
            for await report in manager.diagnosticReports {
                if let report = CrashReport(report) { receive([report]) }
            }
        }
    }
    #endif
}

extension CrashReportListener: MXMetricManagerSubscriber {
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            receive(CrashReport.all(in: payload))
        }
    }
}
