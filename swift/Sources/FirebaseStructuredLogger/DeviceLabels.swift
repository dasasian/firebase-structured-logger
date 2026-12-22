import Foundation

enum DeviceLabels {
    static let current: [String: String] = [
        "platform": "ios",
        "deviceModel": modelIdentifier(),
        "osVersion": osVersion(ProcessInfo.processInfo.operatingSystemVersion),
    ]

    static func osVersion(_ version: OperatingSystemVersion) -> String {
        let patch = version.patchVersion == 0 ? "" : ".\(version.patchVersion)"
        return "\(version.majorVersion).\(version.minorVersion)\(patch)"
    }

    private static func modelIdentifier() -> String {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return simulated }
        var system = utsname()
        uname(&system)
        return withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
