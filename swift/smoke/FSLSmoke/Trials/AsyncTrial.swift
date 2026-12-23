import FirebaseStructuredLogger

enum ServerFailure {
    case ownError, network, decoding
}

@MainActor
func startAsyncTrial(_ failure: ServerFailure, sentence: String) async {
    do {
        print(try await refreshAccount(failure))
    } catch {
        FSL.error(sentence, error)
    }
}

@MainActor
func startDeepAsyncTrial() async {
    print(await refreshAccountAndLogInside())
}
