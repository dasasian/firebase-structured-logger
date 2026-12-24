import FirebaseStructuredLogger
import Foundation

func refreshOrders(from address: URL) async {
    do {
        _ = try await URLSession.shared.data(from: address)
    } catch let error as URLError where error.code == .cancelled {
        FSL.debug("refreshing the orders was cancelled")
    } catch {
        FSL.error("refreshing the orders failed", error, context: ["attempt": 1])
    }
}

func cacheWasStale(ageInSeconds: Int) {
    FSL.warning("the order cache was stale", context: ["ageInSeconds": ageInSeconds])
    FSL.info("reading the orders from the server")
}
