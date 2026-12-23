import Foundation

extension FSL {
    /// A ready `logFunction` for a log receiver at an address: it posts the entry as JSON to `url`.
    ///
    /// It throws, so the entry waits and is sent again, when the answer is outside 200 to 299, when
    /// it is a redirect, when the server cannot be reached or nothing has moved for a minute, and
    /// when `token` or `headers` throws.
    ///
    /// - Parameters:
    ///   - url: The receiver's address.
    ///   - token: The sign-in token, sent as `Authorization: Bearer <token>`. Asked for each send,
    ///     because a token expires. With no token, or an empty one, no `Authorization` header is sent.
    ///   - headers: More headers, such as App Check's `X-Firebase-AppCheck`. Asked for each send. One
    ///     given here replaces fsl's own of the same name, whatever its case.
    public static func httpsLogFunction(
        _ url: URL,
        token: (@Sendable () async throws -> String?)? = nil,
        headers: (@Sendable () async throws -> [String: String])? = nil
    ) -> @Sendable (LogPayload) async throws -> Void {
        httpsLogFunction(url, token: token, headers: headers, idleSecondsAllowed: 60)
    }

    static func httpsLogFunction(
        _ url: URL,
        token: (@Sendable () async throws -> String?)?,
        headers: (@Sendable () async throws -> [String: String])?,
        idleSecondsAllowed: TimeInterval
    ) -> @Sendable (LogPayload) async throws -> Void {
        { payload in
            var request = URLRequest(url: url, timeoutInterval: idleSecondsAllowed)
            request.httpMethod = "POST"
            request.httpBody = try JSONEncoder().encode(payload)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if let token = try await token?(), !token.isEmpty {
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
            for (name, value) in try await headers?() ?? [:] {
                request.setValue(value, forHTTPHeaderField: name)
            }
            let (_, response) = try await URLSession.shared.data(for: request, delegate: RedirectRefusal())
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard 200..<300 ~= status else { throw LogRefused(status: status) }
        }
    }
}

private struct LogRefused: Error {
    let status: Int
}

private final class RedirectRefusal: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}
