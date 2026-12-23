import Network
import os
#if canImport(UIKit)
import UIKit
#endif

final class SystemSignals: Sendable {
    private let monitor = NWPathMonitor()
    private let timer: any DispatchSourceTimer

    init(_ client: FSLClient) {
        let queue = DispatchQueue(label: "FirebaseStructuredLogger.signals")

        let hasReportedTheStartingState = OSAllocatedUnfairLock(initialState: false)
        monitor.pathUpdateHandler = { [weak client] path in
            let isAChange = hasReportedTheStartingState.withLock { reported in
                defer { reported = true }
                return reported
            }
            let isOnline = path.status == .satisfied
            if isAChange { client?.connectionChanged(isOnline: isOnline) } else { client?.connectionStartsAs(isOnline: isOnline) }
        }
        monitor.start(queue: queue)

        timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 60, repeating: 60)
        timer.setEventHandler { [weak client] in client?.minutePassed() }
        timer.resume()

        #if canImport(UIKit)
        let center = NotificationCenter.default
        _ = center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak client] _ in
            guard let client else { return }
            client.enteredBackground()
            MainActor.assumeIsolated { Self.keepTheAppRunningUntilSent(client) }
        }
        _ = center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak client] _ in
            client?.enteredForeground()
        }
        _ = center.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil) { [weak client] _ in
            client?.memoryRanShort()
        }
        #endif
    }

    deinit {
        monitor.cancel()
        timer.cancel()
    }

    #if canImport(UIKit)
    @MainActor
    private static func keepTheAppRunningUntilSent(_ client: FSLClient) {
        let application = UIApplication.shared
        let task = OSAllocatedUnfairLock(initialState: UIBackgroundTaskIdentifier.invalid)
        let end: @MainActor @Sendable () -> Void = {
            let running = task.withLock { identifier in
                defer { identifier = .invalid }
                return identifier
            }
            if running != .invalid { application.endBackgroundTask(running) }
        }
        let started = application.beginBackgroundTask(expirationHandler: end)
        task.withLock { $0 = started }
        Task {
            await client.settled()
            end()
        }
    }
    #endif
}
