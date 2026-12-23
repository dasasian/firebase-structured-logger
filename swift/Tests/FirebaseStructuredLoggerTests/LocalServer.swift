import Foundation
import Network
import os

/// A real HTTP server on this machine, for what only a socket shows: redirects, headers, silence.
final class LocalServer: Sendable {
    struct Request: Sendable {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data
    }

    enum Answer: Sendable {
        case status(Int)
        case silence
    }

    private struct State {
        var requests: [Request] = []
        var answer: Answer
        var connections: [NWConnection] = []
    }

    private let listener: NWListener
    private let state: OSAllocatedUnfairLock<State>

    var requests: [Request] { state.withLock { $0.requests } }
    var url: URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)/fsl-client-logs")! }

    var answer: Answer {
        get { state.withLock { $0.answer } }
        set { state.withLock { $0.answer = newValue } }
    }

    init(answer: Answer = .status(204)) throws {
        state = OSAllocatedUnfairLock(initialState: State(answer: answer))
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        listener = try NWListener(using: parameters)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [state] connection in
            state.withLock { $0.connections.append(connection) }
            connection.start(queue: .global())
            Self.read(connection, Data(), state)
        }
        listener.start(queue: .global())
        guard ready.wait(timeout: .now() + 5) == .success else { throw CocoaError(.featureUnsupported) }
    }

    func stop() {
        listener.cancel()
        state.withLock { $0.connections }.forEach { $0.cancel() }
    }

    private static func read(_ connection: NWConnection, _ received: Data, _ state: OSAllocatedUnfairLock<State>) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
            let received = received + (data ?? Data())
            if let request = request(in: received) {
                let answer = state.withLock { state in
                    state.requests.append(request)
                    return state.answer
                }
                send(request.path == "/elsewhere" ? .status(200) : answer, on: connection)
            } else if !isComplete, error == nil {
                read(connection, received, state)
            }
        }
    }

    private static func request(in received: Data) -> Request? {
        guard let endOfHead = received.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let lines = String(decoding: received[..<endOfHead.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let name = line[..<colon].lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers[name] = headers[name].map { "\($0), \(value)" } ?? value
        }
        let body = Data(received[endOfHead.upperBound...])
        guard body.count >= Int(headers["content-length"] ?? "0") ?? 0 else { return nil }
        let firstLine = lines[0].components(separatedBy: " ")
        return Request(method: firstLine[0], path: firstLine[1], headers: headers, body: body)
    }

    private static func send(_ answer: Answer, on connection: NWConnection) {
        guard case .status(let status) = answer else { return }
        let location = 300..<400 ~= status ? "Location: /elsewhere\r\n" : ""
        let response = "HTTP/1.1 \(status) Answer\r\n\(location)Content-Length: 0\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
    }
}
