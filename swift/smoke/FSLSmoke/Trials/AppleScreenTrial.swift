import FirebaseStructuredLogger
import MessageUI
import UIKit

/// Shows one of Apple's own screens with fsl's mark, warns while it is open, closes it and warns
/// again: the first warning must name that screen, and the second the screen beneath.
@MainActor
func showForAMoment(_ controller: UIViewController, as name: StaticString) async {
    controller.fslScreen(name)
    guard let presenter = frontController() else { return FSL.warning("smoke: nothing to show a screen on") }
    presenter.present(controller, animated: true)
    try? await Task.sleep(for: .seconds(4))
    FSL.warning("smoke: warning while Apple's screen is open")
    presenter.dismiss(animated: true)
    try? await Task.sleep(for: .seconds(2))
    FSL.warning("smoke: warning after Apple's screen closed")
}

@MainActor
func startCameraTrial() async {
    guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return FSL.warning("smoke: this device has no camera") }
    let camera = UIImagePickerController()
    camera.sourceType = .camera
    await showForAMoment(camera, as: "Camera")
}

@MainActor
func startMailTrial() async {
    guard MFMailComposeViewController.canSendMail() else { return FSL.warning("smoke: this device has no mail account") }
    await showForAMoment(MFMailComposeViewController(), as: "Mail")
}

@MainActor
func startMessageTrial() async {
    guard MFMessageComposeViewController.canSendText() else { return FSL.warning("smoke: this device sends no messages") }
    await showForAMoment(MFMessageComposeViewController(), as: "Message")
}

@MainActor
private func frontController() -> UIViewController? {
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    var front = windows.first(where: \.isKeyWindow)?.rootViewController
    while let presented = front?.presentedViewController { front = presented }
    return front
}
