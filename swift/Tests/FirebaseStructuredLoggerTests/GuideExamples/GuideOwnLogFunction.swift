import FirebaseStructuredLogger
import Foundation

func sendToTheLogServer(_ payload: LogPayload) async throws {
    var request = URLRequest(url: URL(string: "https://api.example.com/fsl-client-logs")!)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(payload)
    let (_, response) = try await URLSession.shared.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 422 { throw FSL.EntryRefused("422") }
    if status == 413 { throw FSL.EntryRefused("413", tooLarge: true) }
    guard 200..<300 ~= status else { throw URLError(.badServerResponse) }
}

func setUpLoggingToTheLogServer() {
    FSL.configure(appId: "my-app", releaseId: "1.0+1", consent: .pending, logFunction: sendToTheLogServer)
}
