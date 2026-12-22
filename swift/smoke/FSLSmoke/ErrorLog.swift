import Foundation
import UIKit

enum StackShape: String {
    case oneLine, addresses, reportLocation
}

/// Saves and sends one ERROR. Never inlined, so that the first return address is always inside
/// this function and can be dropped.
@MainActor
@inline(never)
func logError(
    _ sentence: String,
    _ error: any Error,
    shape: StackShape = .addresses,
    file: String = #fileID,
    line: Int = #line,
    function: String = #function
) {
    let addressStack = Thread.callStackReturnAddresses
        .dropFirst()
        .compactMap { StackLine(returnAddress: $0.uintValue)?.text }
        .joined(separator: "\n")
    let bridged = error as NSError
    var detail = ErrorDetail(
        message: bridged.localizedDescription,
        name: bridged.domain,
        code: bridged.code,
        cause: (bridged.userInfo[NSUnderlyingErrorKey] as? NSError)?.localizedDescription
    )
    var payload = LogPayload(
        message: sentence,
        labels: deviceLabels(errorType: bridged.domain),
        jsonPayload: JSONPayload(context: Context(file: file, line: line, function: function))
    )
    switch shape {
    case .oneLine:
        detail.stack = "    at \(function) (\(file):\(line))"
    case .addresses:
        detail.stack = addressStack
    case .reportLocation:
        payload.jsonPayload.type =
            "type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent"
        payload.jsonPayload.serviceContext = [
            "service": payload.labels["appId"] ?? "", "version": payload.labels["releaseId"] ?? "",
        ]
        payload.jsonPayload.context?.reportLocation =
            ReportLocation(filePath: file, lineNumber: line, functionName: function)
        payload.jsonPayload.nativeStack = addressStack
    }
    detail.thrownStack = thrownStackLines(of: error)
    payload.jsonPayload.error = detail
    RecordStore.shared.log(payload)
}

@MainActor
func deviceLabels(errorType: String) -> [String: String] {
    var system = utsname()
    uname(&system)
    let model = withUnsafeBytes(of: &system.machine) { bytes in
        String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
    }
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "?"
    let build = info?["CFBundleVersion"] as? String ?? "?"
    return [
        "appId": "fsl-smoke",
        "platform": "ios",
        "releaseId": "\(version)+\(build)",
        "errorType": errorType,
        "deviceModel": model,
        "osVersion": UIDevice.current.systemVersion,
    ]
}
