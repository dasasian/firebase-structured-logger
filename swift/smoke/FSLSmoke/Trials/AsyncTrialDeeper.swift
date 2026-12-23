import FirebaseStructuredLogger
import Foundation

private struct Profile: Decodable {
    let name: String
}

private let addressNothingListensOn = URL(string: "http://127.0.0.1:9/")!

/// The chains below are kept from being inlined to stand for functions of a real app's size.
/// An inlined `async` function leaves no frame and no way for `atos` to bring it back.
@inline(never)
func refreshAccount(_ failure: ServerFailure) async throws -> Int {
    let count = try await loadProfile(failure)
    return count + 1
}

@inline(never)
func loadProfile(_ failure: ServerFailure) async throws -> Int {
    let count = try await fetchFromServer(failure)
    return count + 1
}

@inline(never)
func fetchFromServer(_ failure: ServerFailure) async throws -> Int {
    try await Task.sleep(for: .milliseconds(50))
    switch failure {
    case .ownError:
        throw TrialError.diskFull
    case .network:
        let (data, _) = try await URLSession.shared.data(from: addressNothingListensOn)
        return data.count
    case .decoding:
        return try JSONDecoder().decode(Profile.self, from: Data("{}".utf8)).name.count
    }
}

@inline(never)
func refreshAccountAndLogInside() async -> Int {
    let count = await loadProfileAndLogInside()
    return count + 1
}

@inline(never)
func loadProfileAndLogInside() async -> Int {
    let count = await logAfterSuspending()
    return count + 1
}

@inline(never)
func logAfterSuspending() async -> Int {
    try? await Task.sleep(for: .milliseconds(50))
    FSL.error("smoke: logged deep inside async", TrialError.diskFull)
    return 1
}
