import FirebaseStructuredLogger
import Foundation

struct Draft: Decodable {
    let text: String
}

func restoreDraft(from saved: Data) -> Draft? {
    FSL.bc.action("restore_draft")
    do {
        return try JSONDecoder().decode(Draft.self, from: saved)
    } catch {
        FSL.bc.handledError(error)
        FSL.bc.state("draft_discarded")
        return nil
    }
}
