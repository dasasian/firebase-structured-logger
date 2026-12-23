import FirebaseStructuredLogger
import Foundation

struct Refused: Error {
    let status: Int
}

/// What became of the sends. The first attempt of the late entry is refused, as a send fails when
/// the phone is offline, so that fsl sends it again later with its own time.
actor Sends {
    private(set) var delivered = 0
    private(set) var failed = 0
    private var hasRefusedTheLateEntry = false

    func refuses(isTheLateEntry: Bool) -> Bool {
        if !isTheLateEntry || hasRefusedTheLateEntry { return false }
        hasRefusedTheLateEntry = true
        return true
    }

    func finished(delivered wasDelivered: Bool) {
        if wasDelivered { delivered += 1 } else { failed += 1 }
    }
}

func postToCallable(_ url: URL) -> @Sendable (LogPayload) async throws -> Void {
    { payload in
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["data": payload.jsonObject])
        let (_, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard 200..<300 ~= status else { throw Refused(status: status) }
    }
}

func logFunction(_ settings: Settings, counting sends: Sends) -> @Sendable (LogPayload) async throws -> Void {
    let token = settings.token
    let deliver = switch settings.form {
    case .callable: postToCallable(settings.url)
    case .plain: FSL.httpsLogFunction(settings.url, token: { token })
    }
    return { payload in
        if await sends.refuses(isTheLateEntry: payload.message == settings.lateMessage) {
            throw Refused(status: 0)
        }
        do {
            try await deliver(payload)
        } catch {
            await sends.finished(delivered: false)
            throw error
        }
        await sends.finished(delivered: true)
    }
}
