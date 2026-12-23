import AppKit
import FirebaseStructuredLogger
import Foundation
import SwiftUI

let attemptsPerPath = 4
let entriesExpected = 10
let secondsAllowed = 180

enum CheckoutError: Error {
    case declined
}

func stop(_ reason: String) -> Never {
    print(reason)
    exit(1)
}

/// The waiting entries are files under the user's Library folder. Without a home of its own the
/// program would write into the person's, and send what another program left there.
func requireAHomeOfItsOwn(_ environment: [String: String]) {
    guard let home = environment["CFFIXED_USER_HOME"], !home.isEmpty else { stop("CFFIXED_USER_HOME is not set") }
    let support = URL.applicationSupportDirectory.resolvingSymlinksInPath().path(percentEncoded: false)
    let given = URL(filePath: home, directoryHint: .isDirectory).resolvingSymlinksInPath().path(percentEncoded: false)
    if !support.hasPrefix(given) { stop("the Library folder is not under CFFIXED_USER_HOME, so nothing is logged") }
}

/// A screen is named by a mark on what is shown, so the program shows one, in a window of its own
/// that nobody sees.
@MainActor
func showCheckout() async -> NSWindow {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 100, height: 100), styleMask: [], backing: .buffered, defer: false)
    window.contentView = NSHostingView(rootView: Text("checkout").fslScreen("Checkout"))
    window.orderBack(nil)
    for _ in 0..<100 where (FSL.currentPlaceLabels()["screen"] ?? nil) == nil {
        try? await Task.sleep(for: .milliseconds(50))
    }
    if (FSL.currentPlaceLabels()["screen"] ?? nil) == nil { stop("the screen Checkout did not appear") }
    return window
}

func arriveAtCheckout(thenDo firstAction: StaticString, errorMessage: String) {
    FSL.bc.action(firstAction)
    FSL.bc.action("tap_place_order")
    FSL.error(errorMessage, CheckoutError.declined)
}

let environment = ProcessInfo.processInfo.environment
requireAHomeOfItsOwn(environment)
let settings: Settings
do {
    settings = try Settings(environment)
} catch let missing as Settings.Missing {
    stop("\(missing.name) is not set or not usable")
}
let sends = Sends()

FSL.configure(
    appId: settings.appId,
    releaseId: settings.releaseId,
    consent: .granted,
    minSeverity: .debug,
    rateLimitOptions: RateLimitConfig(summaryIntervalMinutes: 0),
    logFunction: logFunction(settings, counting: sends)
)
FSL.setUser("smoke-user", labels: ["smokeRunId": settings.runId])

let checkout = await showCheckout()
for firstAction: StaticString in ["apply_discount", "edit_quantity"] {
    for _ in 0..<attemptsPerPath {
        arriveAtCheckout(thenDo: firstAction, errorMessage: settings.errorMessage)
    }
}
FSL.sendFeedback(settings.feedbackText, attachments: [settings.fileName: Data(settings.feedbackText.utf8)])
let writtenAtMilliseconds = Int64((Date().timeIntervalSince1970 * 1000).rounded())
FSL.warning(settings.lateMessage, labels: ["smokeWrittenAt": String(writtenAtMilliseconds)])

// The repeat summaries and the late entry go on fsl's minute timer.
for _ in 0..<secondsAllowed {
    if await sends.delivered >= entriesExpected { break }
    try await Task.sleep(for: .seconds(1))
}

let delivered = await sends.delivered
let failed = await sends.failed
if failed > 0 { stop("\(failed) sends failed") }
if delivered < entriesExpected { stop("only \(delivered) of \(entriesExpected) entries were sent in \(secondsAllowed) s") }
print("the iOS client sent every entry")
