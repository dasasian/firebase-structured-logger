import Foundation

enum ContextValues {
    static func json(of context: [String: any Encodable & Sendable]) -> [String: JSONValue]? {
        guard !context.isEmpty else { return nil }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(date.iso8601WithMilliseconds)
        }
        encoder.nonConformingFloatEncodingStrategy = .convertToString(positiveInfinity: "Infinity", negativeInfinity: "-Infinity", nan: "NaN")
        var values: [String: JSONValue] = [:]
        for (key, value) in context {
            do {
                values[key] = try JSONDecoder().decode(JSONValue.self, from: encoder.encode(value))
            } catch {
                Diagnostics.log.error("A context value could not be encoded and is left out: \(key, privacy: .public)")
            }
        }
        return values
    }
}
