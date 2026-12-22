@MainActor
func openWorkspace(shape: StackShape, sentence: String) {
    restoreDraft(shape: shape, sentence: sentence)
}

@MainActor
func restoreDraft(shape: StackShape, sentence: String) {
    do {
        try readDraft(named: "draft")
    } catch {
        logError(sentence, error, shape: shape)
    }
}

func readDraft(named name: String) throws {
    if !name.isEmpty { throw TrialError.diskFull }
}
