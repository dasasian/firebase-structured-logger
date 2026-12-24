import FirebaseStructuredLogger

extension FSL.LabelKey {
    static let storeId: Self = "storeId"
    static let basketId: Self = "basketId"
}

func storeWasChosen(_ storeId: String) {
    FSL.setLabels([.storeId: storeId])
}

func userChanged(to userId: String?) {
    if let userId {
        FSL.setUser(userId, labels: ["plan": "team"])
    } else {
        FSL.clearUser()
    }
}

func checkoutFailed(_ basketId: String, _ error: any Error) {
    FSL.error("checkout failed", error, labels: [.basketId: basketId])
}
