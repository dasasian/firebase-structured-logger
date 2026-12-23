import Foundation
import os

/// How long a trace may take before it is reported.
public struct TraceLimits: Sendable {
    let warnAfter: Duration?
    let steps: [String: Duration]

    /// - Parameters:
    ///   - warnAfter: The limit of a whole run.
    ///   - steps: The limit of each step, by its name.
    public init(warnAfter: Duration? = nil, steps: [String: Duration] = [:]) {
        self.warnAfter = warnAfter
        self.steps = steps
    }
}

/// One run of a trace. A run sends one warning, the first time it is found over a limit while it is
/// still going; one in time sends nothing, and neither does a run during which the app was in the
/// background. Limits are checked once a second.
public final class Trace: Sendable {
    struct Slow {
        struct Timing: Encodable, Sendable {
            let elapsedMs: Int
            let limitMs: Int
            let steps: [String: Int]
            let waiting: [String]
        }

        let step: String?
        let timing: Timing

        func message(of traceName: String) -> String {
            let subject = step.map { "\($0) " } ?? ""
            return "\(traceName) slow: \(subject)passed \(timing.limitMs) ms, still waiting"
        }

        func labels(of run: Trace) -> FSL.Labels {
            var labels: FSL.Labels = ["trace": run.name, "run": run.run, "slow": step == nil ? "trace" : "step"]
            if let step { labels["step"] = step }
            return labels
        }
    }

    private struct Progress {
        var finished: [String: Int] = [:]
        var running: [(name: String, since: Duration)] = []
        var hasEnded = false
    }

    let name: String
    let run: String
    private let limits: TraceLimits?
    private let client: FSLClient
    private let elapsed: @Sendable () -> Duration
    private let startedAt: Duration
    private let progress = OSAllocatedUnfairLock(initialState: Progress())

    init(name: String, limits: TraceLimits?, client: FSLClient, elapsed: @escaping @Sendable () -> Duration) {
        self.name = name
        self.limits = limits
        self.client = client
        self.elapsed = elapsed
        startedAt = elapsed()
        let characters = "0123456789abcdefghijklmnopqrstuvwxyz"
        let randomTail = String((0..<6).compactMap { _ in characters.randomElement() })
        run = String(Date().millisecondsSince1970, radix: 36) + randomTail
    }

    /// Runs `body` as the step `name`, where the caller runs. When it throws, the trail gets the
    /// step `<name> failed` before the caller sees the error, which is passed on unchanged. A
    /// cancelled call adds nothing, and neither does a step called after `end()`.
    public func step<T>(
        _ name: StaticString,
        isolation: isolated (any Actor)? = #isolation,
        _ body: () async throws -> T
    ) async rethrows -> T {
        try await step(named: name.description, isolation: isolation, body)
    }

    package func step<T>(
        named name: String,
        isolation: isolated (any Actor)? = #isolation,
        _ body: () async throws -> T
    ) async rethrows -> T {
        guard start(name) else { return try await body() }
        do {
            let result = try await body()
            finish(name, failedWith: nil)
            return result
        } catch {
            finish(name, failedWith: error)
            throw error
        }
    }

    /// Starts the step `name`, for a step that one place begins and another ends, with
    /// `TraceStep.end`. It is timed as `step` times its body. A step that is never ended goes on, and
    /// is reported once it is over its limit. A step started after `end()` is not timed.
    public func startStep(_ name: StaticString) -> TraceStep {
        startStep(named: name.description)
    }

    package func startStep(named name: String) -> TraceStep {
        TraceStep(trace: start(name) ? self : nil, name: name)
    }

    /// Ends the run. A second call does nothing.
    public func end() {
        progress.withLock { $0.hasEnded = true }
        client.stopJudging(self)
    }

    func slowNow() -> Slow? {
        guard let limits else { return nil }
        let moment = elapsed()
        return progress.withLock { progress in
            func slow(_ step: String?, since: Duration, limit: Duration?) -> Slow? {
                guard let limit, moment - since >= limit else { return nil }
                return Slow(step: step, timing: Slow.Timing(
                    elapsedMs: Self.milliseconds(moment - since), limitMs: Self.milliseconds(limit),
                    steps: progress.finished, waiting: progress.running.map(\.name)
                ))
            }
            if progress.hasEnded { return nil }
            if let wholeRun = slow(nil, since: startedAt, limit: limits.warnAfter) { return wholeRun }
            for step in progress.running {
                if let slowStep = slow(step.name, since: step.since, limit: limits.steps[step.name]) { return slowStep }
            }
            return nil
        }
    }

    private func start(_ step: String) -> Bool {
        let moment = elapsed()
        return progress.withLock { progress in
            if progress.hasEnded { return false }
            if let index = progress.running.firstIndex(where: { $0.name == step }) {
                progress.running[index].since = moment
            } else {
                progress.running.append((step, moment))
            }
            return true
        }
    }

    fileprivate var hasEnded: Bool {
        progress.withLock { $0.hasEnded }
    }

    fileprivate func finish(_ step: String, failedWith error: (any Error)?) {
        if let error, !Self.isCancellation(error) { client.addStep(state: "\(step) failed") }
        let moment = elapsed()
        progress.withLock { progress in
            guard !progress.hasEnded, let index = progress.running.firstIndex(where: { $0.name == step }) else { return }
            progress.finished[step] = Self.milliseconds(moment - progress.running[index].since)
            progress.running.remove(at: index)
        }
    }

    private static func isCancellation(_ error: any Error) -> Bool {
        if error is CancellationError { return true }
        let bridged = error as NSError
        return (bridged.domain == NSURLErrorDomain && bridged.code == NSURLErrorCancelled)
            || (bridged.domain == NSCocoaErrorDomain && bridged.code == NSUserCancelledError)
    }

    private static func milliseconds(_ duration: Duration) -> Int {
        Int((duration / .milliseconds(1)).rounded())
    }
}

/// One step of a `Trace`, from `Trace.startStep`. It can be ended from any thread or actor.
public final class TraceStep: Sendable {
    private let trace: Trace?
    private let name: String
    private let hasEnded = OSAllocatedUnfairLock(initialState: false)

    fileprivate init(trace: Trace?, name: String) {
        self.trace = trace
        self.name = name
    }

    /// Ends the step. With an `error` it is a step that failed, as when the body of `Trace.step`
    /// throws it: the trail gets `<name> failed`, and nothing for a cancelled call. A second call
    /// does nothing, and neither does one after the trace has ended.
    public func end(_ error: (any Error)? = nil) {
        let isFirst = hasEnded.withLock { hasEnded in
            defer { hasEnded = true }
            return !hasEnded
        }
        guard isFirst, let trace, !trace.hasEnded else { return }
        trace.finish(name, failedWith: error)
    }
}
