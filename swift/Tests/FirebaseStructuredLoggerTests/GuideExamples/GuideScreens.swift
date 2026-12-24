import FirebaseStructuredLogger
import SwiftUI

struct OrdersScreen: View {
    let orderIds: [String]
    let isLocked: Bool
    @State private var isShowingHelp = false

    var body: some View {
        NavigationStack {
            List(orderIds, id: \.self) { id in
                NavigationLink("Order \(id)") {
                    List { Text("Total").fslView("OrderSummary") }
                        .fslScreen("Order", route: "/orders/:id", ids: [id])
                }
            }
            .toolbar { Button("Help", fslAction: "open_help") { isShowingHelp = true } }
            .sheet(isPresented: $isShowingHelp) {
                Text("Help").fslScreen("Help")
            }
            .fslScreen("Orders", route: "/orders")
        }
        .overlay {
            if isLocked {
                Color.black.fslScreen("Locked", inFront: true)
            }
        }
    }
}
