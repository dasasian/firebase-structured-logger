import FirebaseStructuredLogger

@MainActor
func openWorkspace(sentence: String) {
    restoreDraft(sentence: sentence)
}

@MainActor
func restoreDraft(sentence: String) {
    do {
        try readDraft(named: "draft")
    } catch {
        FSL.error(sentence, error)
    }
}

func readDraft(named name: String) throws {
    if !name.isEmpty { throw TrialError.diskFull }
}
