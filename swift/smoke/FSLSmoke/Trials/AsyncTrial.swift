@MainActor
func startAsyncTrial() async {
    do {
        try await refreshAccount()
    } catch {
        logError("smoke: async refresh failed", error)
    }
}

@MainActor
func startDeepAsyncTrial() async {
    await refreshAccountAndLogInside()
}
