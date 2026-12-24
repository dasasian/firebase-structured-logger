import FirebaseStructuredLogger
import SwiftUI

struct CheckoutControls: View {
    @State private var savesCard = false
    @State private var isPaying = false

    var body: some View {
        List {
            Toggle("Save card", isOn: $savesCard.fslAction("save_card"))
            Button("Pay", fslAction: "tap_pay") { isPaying = true }
            Button(fslAction: "tap_help") {
                isPaying = false
            } label: {
                Image(systemName: "questionmark")
            }
        }
        .refreshable {
            FSL.bc.action("refresh_checkout")
        }
    }
}
