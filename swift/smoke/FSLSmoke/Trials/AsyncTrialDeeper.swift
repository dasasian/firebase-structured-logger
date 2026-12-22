func refreshAccount() async throws {
    try await loadProfile()
}

func loadProfile() async throws {
    try await fetchFromServer()
}

func fetchFromServer() async throws {
    try await Task.sleep(for: .milliseconds(50))
    throw TrialError.diskFull
}

func refreshAccountAndLogInside() async {
    await loadProfileAndLogInside()
}

func loadProfileAndLogInside() async {
    await logAfterSuspending()
}

func logAfterSuspending() async {
    try? await Task.sleep(for: .milliseconds(50))
    await logError("smoke: logged deep inside async", TrialError.diskFull)
}
