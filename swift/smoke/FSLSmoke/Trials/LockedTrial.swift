import FirebaseStructuredLogger
import UIKit

/// Warns 20 seconds from now, for a phone that is locked in the meantime: iOS closes the protected
/// files some 10 seconds after the lock. The warning says whether they were closed.
@MainActor
func startLockedTrial() async {
    let time = UIApplication.shared.beginBackgroundTask()
    try? await Task.sleep(for: .seconds(20))
    let state = UIApplication.shared.isProtectedDataAvailable ? "open" : "closed"
    FSL.warning("smoke: warning with the phone's protected files \(state)")
    try? await Task.sleep(for: .seconds(3))
    UIApplication.shared.endBackgroundTask(time)
}
