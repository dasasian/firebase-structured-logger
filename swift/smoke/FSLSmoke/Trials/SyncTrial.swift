enum TrialError: Int, Error {
    case diskFull = 7
}

@MainActor
func startSyncTrial(shape: StackShape, sentence: String) {
    openWorkspace(shape: shape, sentence: sentence)
}
