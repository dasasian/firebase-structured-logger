import FirebaseStructuredLogger
import Foundation
import os
import PhotosUI
import SafariServices
import SwiftUI
import UIKit

/// What a package test cannot show, because its process has no window scene and UIKit then presents
/// nothing: real sheets, full screens, the camera and a swipe that is taken back. An app of its own,
/// which `swift/test.sh` builds and runs on the simulator, with the public names only.
final class Sent: Sendable {
    private let entries = OSAllocatedUnfairLock(initialState: [LogPayload]())

    func add(_ entry: LogPayload) { entries.withLock { $0.append(entry) } }

    func entry(_ message: String) -> LogPayload? { entries.withLock { $0.first { $0.message == message } } }
}

let sent = Sent()

extension LogPayload {
    var screens: [String] { (breadcrumbs ?? []).filter { $0.type == .nav }.map(\.name) }
}

struct PushedItem: View {
    let isItemMarked: Bool
    @State private var path = [1]

    var body: some View {
        NavigationStack(path: $path) {
            Text("home")
                .fslScreen("Home")
                .navigationDestination(for: Int.self) { _ in
                    if isItemMarked {
                        Text("item").fslScreen("Item")
                    } else {
                        Text("item")
                    }
                }
        }
    }
}

/// A dismissal or a pop that a test moves as a finger would.
final class Dragged: NSObject, UIViewControllerTransitioningDelegate, UIViewControllerAnimatedTransitioning,
    UINavigationControllerDelegate
{
    let drag = UIPercentDrivenInteractiveTransition()
    nonisolated(unsafe) var delegateOfTheStack: (any UINavigationControllerDelegate)?

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || delegateOfTheStack?.responds(to: selector) == true
    }

    override func forwardingTarget(for selector: Selector!) -> Any? { delegateOfTheStack }

    func navigationController(
        _ navigation: UINavigationController, animationControllerFor operation: UINavigationController.Operation,
        from: UIViewController, to: UIViewController
    ) -> (any UIViewControllerAnimatedTransitioning)? { self }

    func navigationController(
        _ navigation: UINavigationController, interactionControllerFor animator: any UIViewControllerAnimatedTransitioning
    ) -> (any UIViewControllerInteractiveTransitioning)? { drag }

    func animationController(forDismissed dismissed: UIViewController) -> (any UIViewControllerAnimatedTransitioning)? { self }

    func interactionControllerForDismissal(
        using animator: any UIViewControllerAnimatedTransitioning
    ) -> (any UIViewControllerInteractiveTransitioning)? { drag }

    func transitionDuration(using context: (any UIViewControllerContextTransitioning)?) -> TimeInterval { 0.3 }

    func animateTransition(using context: any UIViewControllerContextTransitioning) {
        let leaving = context.view(forKey: .from)!
        if let beneath = context.view(forKey: .to) {
            context.containerView.insertSubview(beneath, belowSubview: leaving)
            beneath.frame = context.finalFrame(for: context.viewController(forKey: .to)!)
        }
        UIView.animate(withDuration: 0.3) {
            leaving.frame.origin.y = leaving.frame.height
        } completion: { _ in
            context.completeTransition(!context.transitionWasCancelled)
        }
    }
}

@MainActor
final class Cases {
    let scene: UIWindowScene
    private(set) var failures = 0
    private var name = ""
    private var logged = 0

    init(_ scene: UIWindowScene) {
        self.scene = scene
    }

    func expect<Value: Equatable>(_ value: Value, _ expected: Value, _ what: String) {
        if value == expected { return }
        failures += 1
        print("FAIL \(name): \(what): \(value) and not \(expected)")
    }

    private var screen: String? { FSL.currentPlaceLabels()["screen"] ?? nil }

    private func wait(_ what: String, until done: () -> Bool) async {
        let deadline = ContinuousClock.now + .seconds(20)
        while !done() {
            if ContinuousClock.now > deadline {
                failures += 1
                return print("FAIL \(name): waited for \(what)")
            }
            try? await Task.sleep(for: .milliseconds(20))
        }
        try? await Task.sleep(for: .milliseconds(100))
    }

    private func waitForScreen(_ expected: String) async {
        await wait("the screen \(expected), the screen is \(screen ?? "none")") { screen == expected }
    }

    private func entry(_ send: (String) -> Void = { FSL.warning($0) }) async -> LogPayload? {
        logged += 1
        let message = "\(name) \(logged)"
        send(message)
        await wait("the entry") { sent.entry(message) != nil }
        return sent.entry(message)
    }

    private func steps() async -> [String] {
        await entry()?.screens ?? []
    }

    private func controller(_ name: StaticString, style: UIModalPresentationStyle = .fullScreen) -> UIViewController {
        let controller = UIViewController()
        controller.modalPresentationStyle = style
        controller.view.backgroundColor = .systemBackground
        controller.fslScreen(name)
        return controller
    }

    private func present(_ shown: UIViewController, over presenter: UIViewController) async {
        await withCheckedContinuation { continuation in
            presenter.present(shown, animated: true) { continuation.resume() }
        }
    }

    private func dismiss(_ shown: UIViewController) async {
        await withCheckedContinuation { continuation in
            shown.dismiss(animated: true) { continuation.resume() }
        }
    }

    private func navigation(in controller: UIViewController) -> UINavigationController? {
        controller as? UINavigationController ?? controller.children.lazy.compactMap { self.navigation(in: $0) }.first
    }

    func run(_ name: String, over root: UIViewController, _ body: (Cases, UIViewController) async -> Void) async {
        self.name = name
        FSL.clearUser()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = root
        window.makeKeyAndVisible()
        try? await Task.sleep(for: .milliseconds(500))
        print("CASE \(name)")
        await body(self, root)
        root.dismiss(animated: false)
        window.isHidden = true
        window.rootViewController = nil
        try? await Task.sleep(for: .milliseconds(500))
    }

    private func checkout() -> UIViewController {
        UIHostingController(rootView: Text("pay").fslScreen("Checkout"))
    }

    func all() async {
        await run("a camera over a checkout", over: checkout()) { cases, root in
            await cases.waitForScreen("Checkout")
            let camera = UIImagePickerController()
            if UIImagePickerController.isSourceTypeAvailable(.camera) { camera.sourceType = .camera }
            camera.fslScreen("Camera")
            await cases.present(camera, over: root)
            await cases.waitForScreen("Camera")
            var inTheCompletion: LogPayload?
            await withCheckedContinuation { continuation in
                camera.dismiss(animated: true) {
                    FSL.warning("in the completion")
                    continuation.resume()
                }
            }
            await cases.wait("the entry of the completion") { sent.entry("in the completion") != nil }
            inTheCompletion = sent.entry("in the completion")
            cases.expect(inTheCompletion?.labels["screen"], "Checkout", "the screen of an entry logged in the completion")
            cases.expect(inTheCompletion?.screens ?? [], ["Checkout", "Camera", "Checkout"], "its steps")
        }

        for (name, style) in [("a sheet", UIModalPresentationStyle.pageSheet), ("a full screen", .fullScreen)] {
            await run("\(name) over a SwiftUI screen", over: checkout()) { cases, root in
                await cases.waitForScreen("Checkout")
                let help = cases.controller("Help", style: style)
                await cases.present(help, over: root)
                await cases.waitForScreen("Help")
                await cases.dismiss(help)
                await cases.waitForScreen("Checkout")
                let steps = await cases.steps()
                cases.expect(steps, ["Checkout", "Help", "Checkout"], "steps")
            }
        }

        for (name, beneath) in [("UIKit", controller("Checkout")), ("SwiftUI", checkout())] {
            await run("a swipe down over a \(name) screen", over: beneath) { cases, root in
                await cases.waitForScreen("Checkout")
                let dragged = Dragged()
                let camera = cases.controller("Camera")
                camera.transitioningDelegate = dragged
                await cases.present(camera, over: root)
                await cases.waitForScreen("Camera")
                for isLetGo in [false, true] {
                    camera.dismiss(animated: true)
                    try? await Task.sleep(for: .milliseconds(100))
                    dragged.drag.update(0.6)
                    try? await Task.sleep(for: .milliseconds(200))
                    cases.expect(cases.screen, "Camera", "the screen while the finger is on it")
                    isLetGo ? dragged.drag.finish() : dragged.drag.cancel()
                    await cases.wait("the end of the swipe") {
                        camera.transitionCoordinator == nil && (camera.presentingViewController == nil) == isLetGo
                    }
                    let steps = await cases.steps()
                    cases.expect(cases.screen, isLetGo ? "Checkout" : "Camera", "the screen after it")
                    cases.expect(steps, ["Checkout", "Camera"] + (isLetGo ? ["Checkout"] : []), "steps")
                }
            }
        }

        for isItemMarked in [false, true] {
            let name = "a swipe back from \(isItemMarked ? "a marked" : "an unmarked") screen"
            await run(name, over: UIHostingController(rootView: PushedItem(isItemMarked: isItemMarked))) { cases, root in
                await cases.wait("the pushed screen") { cases.navigation(in: root)?.viewControllers.count == 2 }
                let stack = cases.navigation(in: root)!
                let before: String? = isItemMarked ? "Item" : nil
                let stepsBefore = isItemMarked ? ["Item"] : []
                for isLetGo in [false, true] {
                    let dragged = Dragged()
                    dragged.delegateOfTheStack = stack.delegate
                    stack.delegate = dragged
                    stack.popViewController(animated: true)
                    try? await Task.sleep(for: .milliseconds(100))
                    dragged.drag.update(0.6)
                    try? await Task.sleep(for: .milliseconds(200))
                    cases.expect(cases.screen, before, "the screen while the finger is on it")
                    isLetGo ? dragged.drag.finish() : dragged.drag.cancel()
                    await cases.wait("the end of the swipe") {
                        stack.transitionCoordinator == nil && stack.viewControllers.count == (isLetGo ? 1 : 2)
                    }
                    stack.delegate = dragged.delegateOfTheStack
                    let steps = await cases.steps()
                    cases.expect(cases.screen, isLetGo ? "Home" : before, "the screen after it")
                    cases.expect(steps, stepsBefore + (isLetGo ? ["Home"] : []), "steps")
                }
            }
        }

        let tabs = UITabBarController()
        tabs.viewControllers = [controller("Home"), controller("Cart")]
        await run("a change of tab", over: tabs) { cases, _ in
            await cases.waitForScreen("Home")
            tabs.selectedIndex = 1
            await cases.waitForScreen("Cart")
            tabs.selectedIndex = 0
            await cases.waitForScreen("Home")
            let steps = await cases.steps()
            cases.expect(steps, ["Home", "Cart", "Home"], "steps")
        }

        await run("a sheet presented by a screen in front", over: UIViewController()) { cases, root in
            let locked = UIViewController()
            locked.modalPresentationStyle = .fullScreen
            locked.fslScreen("Locked", inFront: true)
            await cases.present(locked, over: root)
            await cases.waitForScreen("Locked")
            let pinPad = cases.controller("PinPad", style: .pageSheet)
            await cases.present(pinPad, over: locked)
            await cases.waitForScreen("PinPad")
            await cases.dismiss(pinPad)
            await cases.waitForScreen("Locked")
        }

        await run("Apple's own controllers", over: checkout()) { cases, root in
            await cases.waitForScreen("Checkout")
            let document = UIDocumentPickerViewController(forOpeningContentTypes: [.item])
            let ofApple: [(StaticString, UIViewController)] = [
                ("Photos", UIImagePickerController()),
                ("Picker", PHPickerViewController(configuration: PHPickerConfiguration())),
                ("Web", SFSafariViewController(url: URL(string: "https://example.com")!)),
                ("Share", UIActivityViewController(activityItems: ["text"], applicationActivities: nil)),
                ("Files", document),
            ]
            for (name, shown) in ofApple {
                shown.fslScreen(name)
                await cases.present(shown, over: root)
                await cases.waitForScreen(name.description)
                await cases.dismiss(shown)
                await cases.waitForScreen("Checkout")
            }
        }
    }
}

final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        FSL.configure(
            appId: "presentation-tests", releaseId: "1", consent: .granted,
            rateLimitOptions: RateLimitConfig(burstLimit: 1000, duplicateLimit: 1000)
        ) { sent.add($0) }
        Task { @MainActor in
            let cases = Cases(scene as! UIWindowScene)
            await cases.all()
            print("DONE failures=\(cases.failures)")
            exit(0)
        }
    }
}

final class App: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = Scene.self
        return configuration
    }
}

setvbuf(stdout, nil, _IONBF, 0)
UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(App.self))
