enum TrialError: Int, Error {
    case diskFull = 7
}

@MainActor
func startSyncTrial(sentence: String) {
    openWorkspace(sentence: sentence)
}
