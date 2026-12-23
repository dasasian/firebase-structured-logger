import FirebaseStructuredLogger
import Foundation
import os

/// What a test sees of what was sent: the real output, after the severity floor, the limits and the
/// consent.
public final class Capture: Sendable {
    private let received = OSAllocatedUnfairLock(initialState: [LogPayload]())

    /// Every entry `logFunction` received, in order.
    public var entries: [LogPayload] { received.withLock { $0 } }

    /// Pass this as `FSL.configure(logFunction:)`.
    public var logFunction: @Sendable (LogPayload) async throws -> Void {
        { [received] payload in received.withLock { $0.append(payload) } }
    }

    /// Empties `entries`. The logger's own state stays; `resetSession()` empties that.
    public func clear() {
        received.withLock { $0 = [] }
    }

    /// Returns once every send already started has reached the log function or failed. A log call
    /// returns before its entry is sent, so a test waits here before it reads `entries`.
    public func settled() async {
        await FSLClient.shared.settled()
    }
}

/// A new, empty capture.
public func captureEntries() -> Capture {
    Capture()
}

/// Empties the trail, the counts of repeats and of dropped entries, and the entries waiting to be
/// sent, and forgets every screen and view, marked or named with `FSL.navigatedTo`. A marked view
/// that is still on show is not known again until it appears again. The setup, the consent and the
/// user stay. The next connection or background change adds its step, whatever an earlier test left.
public func resetSession() {
    FSLClient.shared.resetSession()
}
