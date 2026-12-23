import Foundation

struct RateLimiter {
    static let signaturesKept = 200
    static let actionsInSignature = 3

    struct Signature: Hashable {
        let errorType: String
        let message: String
        let screen: String?
        let actions: [String]
        let releaseId: String
        let userId: String?
    }

    struct Place {
        var screen: String?
        var route: String?
        var path: String?
        var appLabels: [FSL.LabelKey: String] = [:]
    }

    enum Decision {
        case send(repeatKey: String?)
        case countedAsRepeat
        case budgetSpent
        case keptForErrors
    }

    struct Summary {
        let signature: Signature
        let repeatOf: String
        let repeatCount: Int
        let firstSeen: Date
        let lastSeen: Date
        let place: Place
    }

    private struct Repeats {
        var count: Int
        var firstSeen: Date
        var lastSeen: Date
        var place: Place
    }

    private struct Counting {
        var fullCopies = 0
        let repeatKey = UUID().uuidString
        var lastTouched: Date
        var repeats: Repeats?
    }

    var config: RateLimitConfig {
        didSet { available = min(available, Double(config.burstLimit)) }
    }
    private var available: Double
    private var lastRefillAt: Date
    private var counting: [Signature: Counting] = [:]

    init(config: RateLimitConfig, now: Date) {
        self.config = config
        available = Double(config.burstLimit)
        lastRefillAt = now
    }

    private var reserve: Double {
        min(Double(config.reservedForErrors), Double(config.burstLimit) / 2)
    }

    mutating func allow(_ severity: LogSeverity, signature: Signature?, place: Place, at now: Date) -> Decision {
        refill(at: now)
        var counted = signature.map { counting[$0] ?? Counting(lastTouched: now) }
        counted?.lastTouched = now

        if let signature, var repeated = counted, repeated.fullCopies >= config.duplicateLimit {
            var repeats = repeated.repeats ?? Repeats(count: 0, firstSeen: now, lastSeen: now, place: place)
            repeats.count += 1
            repeats.lastSeen = now
            repeats.place = place
            repeated.repeats = repeats
            keep(repeated, for: signature)
            return .countedAsRepeat
        }

        if available < 1 { return .budgetSpent }
        if severity.isLessSevereThanError, available - 1 < reserve { return .keptForErrors }
        available -= 1
        guard let signature, var sent = counted else { return .send(repeatKey: nil) }
        sent.fullCopies += 1
        keep(sent, for: signature)
        return .send(repeatKey: sent.repeatKey)
    }

    mutating func summariesDue(everything: Bool, at now: Date) -> [Summary] {
        let interval = TimeInterval(config.summaryIntervalMinutes * 60)
        var due: [Summary] = []
        for (signature, counted) in counting {
            guard let repeats = counted.repeats else { continue }
            if !everything, now.timeIntervalSince(repeats.firstSeen) < interval { continue }
            due.append(Summary(
                signature: signature, repeatOf: counted.repeatKey, repeatCount: repeats.count,
                firstSeen: repeats.firstSeen, lastSeen: repeats.lastSeen, place: repeats.place
            ))
            counting[signature]?.repeats = nil
        }
        return due.sorted { $0.firstSeen < $1.firstSeen }
    }

    mutating func forgetRepeatCounts() {
        for signature in counting.keys {
            counting[signature]?.repeats = nil
        }
    }

    private mutating func refill(at now: Date) {
        let elapsed = now.timeIntervalSince(lastRefillAt)
        guard elapsed > 0 else { return }
        available = min(Double(config.burstLimit), available + elapsed / Double(config.rechargeSecondsPerLog))
        lastRefillAt = now
    }

    private mutating func keep(_ counted: Counting, for signature: Signature) {
        counting[signature] = counted
        let overflow = counting.count - Self.signaturesKept
        guard overflow > 0 else { return }
        let evictable = counting.filter { $0.value.repeats == nil }.sorted { $0.value.lastTouched < $1.value.lastTouched }
        for (oldest, _) in evictable.prefix(overflow) {
            counting[oldest] = nil
        }
    }
}
