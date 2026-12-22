import Foundation

private struct CallableBody: Encodable {
    var data: LogPayload
}

/// Returns nil when the log function took the entry, else why it did not.
func send(_ payload: LogPayload) async -> String? {
    let address = Bundle.main.object(forInfoDictionaryKey: "FSLLogURL") as? String ?? ""
    if address.isEmpty { return "no log function set" }
    guard let url = URL(string: address), url.host() != nil else {
        return "the address has no host; in the xcconfig write https:/$()/host"
    }
    let isPlainHTTP = Bundle.main.object(forInfoDictionaryKey: "FSLLogProtocol") as? String == "http"
    var request = URLRequest(url: url, timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    do {
        request.httpBody = isPlainHTTP
            ? try JSONEncoder().encode(payload)
            : try JSONEncoder().encode(CallableBody(data: payload))
        let (_, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        return (200..<300).contains(status) ? nil : "HTTP \(status)"
    } catch {
        return error.localizedDescription
    }
}
