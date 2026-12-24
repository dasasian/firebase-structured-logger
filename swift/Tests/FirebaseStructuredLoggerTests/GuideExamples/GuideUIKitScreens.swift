#if canImport(UIKit)
import FirebaseStructuredLogger
import SafariServices
import UIKit

@MainActor
func showTerms(from presenter: UIViewController) {
    let terms = SFSafariViewController(url: URL(string: "https://example.com/terms")!)
    terms.fslScreen("Terms")
    presenter.present(terms, animated: true)
}
#endif
