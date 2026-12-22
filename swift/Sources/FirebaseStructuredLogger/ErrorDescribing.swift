import Foundation

enum ErrorDescribing {
    static func errorType(of error: any Error) -> String {
        if type(of: error) is NSError.Type {
            let bridged = error as NSError
            if bridged.domain == NSURLErrorDomain, let name = urlErrorNames[URLError.Code(rawValue: bridged.code)] {
                return "URLError.\(name)"
            }
            return "\(bridged.domain) \(bridged.code)"
        }
        let typeName = String(describing: type(of: error))
        guard let caseName = caseNameReadWithoutTheAppsOwnText(of: error) else { return typeName }
        return "\(typeName).\(caseName)"
    }

    static func description(of error: any Error) -> String {
        (error as? any LocalizedError)?.errorDescription ?? errorType(of: error)
    }

    static func cause(of error: any Error) -> String? {
        guard let underlying = (error as NSError).userInfo[NSUnderlyingErrorKey] as? any Error else { return nil }
        return "\(errorType(of: underlying)): \(description(of: underlying))"
    }

    static func stack(errorType: String, description: String, fileID: String, line: Int, function: String) -> String {
        let fileName = fileID.split(separator: "/").last.map(String.init) ?? fileID
        let typeLikePrefix = fileName.hasSuffix(".swift") ? String(fileName.dropLast(".swift".count)) : fileName
        let bareFunction = function.prefix { $0 != "(" }
        let oneLineDescription = description.split(whereSeparator: \.isNewline).joined(separator: " ")
        return "\(errorType): \(oneLineDescription)\n    at \(typeLikePrefix).\(bareFunction) (\(fileID):\(line):1)"
    }

    private static func caseNameReadWithoutTheAppsOwnText(of error: any Error) -> String? {
        let dynamicType = type(of: error)
        if dynamicType is any CustomReflectable.Type { return nil }
        let mirror = Mirror(reflecting: error)
        guard mirror.displayStyle == .enum else { return nil }
        if let caseWithValues = mirror.children.first?.label { return caseWithValues }
        let printsItself = dynamicType is any CustomStringConvertible.Type
            || dynamicType is any CustomDebugStringConvertible.Type
            || dynamicType is any TextOutputStreamable.Type
        return printsItself ? nil : String(describing: error)
    }

    static var urlErrorNames: [URLError.Code: String] {
        [
            .unknown: "unknown",
            .cancelled: "cancelled",
            .badURL: "badURL",
            .timedOut: "timedOut",
            .unsupportedURL: "unsupportedURL",
            .cannotFindHost: "cannotFindHost",
            .cannotConnectToHost: "cannotConnectToHost",
            .networkConnectionLost: "networkConnectionLost",
            .dnsLookupFailed: "dnsLookupFailed",
            .httpTooManyRedirects: "httpTooManyRedirects",
            .resourceUnavailable: "resourceUnavailable",
            .notConnectedToInternet: "notConnectedToInternet",
            .redirectToNonExistentLocation: "redirectToNonExistentLocation",
            .badServerResponse: "badServerResponse",
            .userCancelledAuthentication: "userCancelledAuthentication",
            .userAuthenticationRequired: "userAuthenticationRequired",
            .zeroByteResource: "zeroByteResource",
            .cannotDecodeRawData: "cannotDecodeRawData",
            .cannotDecodeContentData: "cannotDecodeContentData",
            .cannotParseResponse: "cannotParseResponse",
            .internationalRoamingOff: "internationalRoamingOff",
            .callIsActive: "callIsActive",
            .dataNotAllowed: "dataNotAllowed",
            .requestBodyStreamExhausted: "requestBodyStreamExhausted",
            .appTransportSecurityRequiresSecureConnection: "appTransportSecurityRequiresSecureConnection",
            .fileDoesNotExist: "fileDoesNotExist",
            .fileIsDirectory: "fileIsDirectory",
            .noPermissionsToReadFile: "noPermissionsToReadFile",
            .dataLengthExceedsMaximum: "dataLengthExceedsMaximum",
            .secureConnectionFailed: "secureConnectionFailed",
            .serverCertificateHasBadDate: "serverCertificateHasBadDate",
            .serverCertificateUntrusted: "serverCertificateUntrusted",
            .serverCertificateHasUnknownRoot: "serverCertificateHasUnknownRoot",
            .serverCertificateNotYetValid: "serverCertificateNotYetValid",
            .clientCertificateRejected: "clientCertificateRejected",
            .clientCertificateRequired: "clientCertificateRequired",
            .cannotLoadFromNetwork: "cannotLoadFromNetwork",
            .cannotCreateFile: "cannotCreateFile",
            .cannotOpenFile: "cannotOpenFile",
            .cannotCloseFile: "cannotCloseFile",
            .cannotWriteToFile: "cannotWriteToFile",
            .cannotRemoveFile: "cannotRemoveFile",
            .cannotMoveFile: "cannotMoveFile",
            .downloadDecodingFailedMidStream: "downloadDecodingFailedMidStream",
            .downloadDecodingFailedToComplete: "downloadDecodingFailedToComplete",
            .backgroundSessionRequiresSharedContainer: "backgroundSessionRequiresSharedContainer",
            .backgroundSessionInUseByAnotherProcess: "backgroundSessionInUseByAnotherProcess",
            .backgroundSessionWasDisconnected: "backgroundSessionWasDisconnected",
        ]
    }
}
