import FirebaseStructuredLogger
import SwiftUI

struct DiagnosticsSetting: View {
    @AppStorage("sharesDiagnostics") private var sharesDiagnostics = false

    var body: some View {
        Toggle("Share diagnostics", isOn: $sharesDiagnostics)
            .onChange(of: sharesDiagnostics) { _, agreed in
                FSL.setConsent(agreed ? .granted : .notGranted)
            }
    }
}
