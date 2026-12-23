import FirebaseStructuredLogger
import Foundation

struct SendFailure: LocalizedError {
    let errorDescription: String?

    init(_ description: String) {
        errorDescription = description
    }
}

/// Posts an entry to the log function of the local settings, and says what happened. With no
/// address the entry counts as taken and stays on the phone only. A Firebase callable takes
/// `jsonObject` in `data`; a plain endpoint takes the entry as `Encodable`.
func send(_ payload: LogPayload) async throws -> String {
    let address = Bundle.main.object(forInfoDictionaryKey: "FSLLogURL") as? String ?? ""
    if address.isEmpty { return "no log function set" }
    guard let url = URL(string: address), url.host() != nil else {
        throw SendFailure("the address has no host; in the xcconfig write https:/$()/host")
    }
    let isPlainHTTP = Bundle.main.object(forInfoDictionaryKey: "FSLLogProtocol") as? String == "http"
    var request = URLRequest(url: url, timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = isPlainHTTP
        ? try JSONEncoder().encode(payload)
        : try JSONSerialization.data(withJSONObject: ["data": payload.jsonObject])
    let (_, response) = try await URLSession.shared.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else { throw SendFailure("HTTP \(status)") }
    return "sent"
}
