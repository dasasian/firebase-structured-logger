#if canImport(UIKit)
import SwiftUI
import UIKit

extension UIViewController {
    /// `.fslScreen` for a screen that UIKit shows: the labels `screen`, `route` and `path`, and one
    /// `nav` step when it comes in front. Call it once, where the app makes or shows the controller.
    /// The controller is a screen while its view is in a window that is shown, and when it goes, the
    /// screen beneath is in front again with no call from the app. A second call renames it.
    ///
    /// fsl adds nothing to the controller or its view and never loads the view, so Apple's own
    /// controllers, such as a photo picker or a mail composer, can be marked too. It looks at the
    /// controller at each turn of the main run loop, and at once when the app calls fsl on the main
    /// thread.
    ///
    /// The parameters are those of `View.fslScreen`. A screen marked inside this one, in a child
    /// controller or in SwiftUI content it hosts, names the entries.
    public func fslScreen(_ name: StaticString, route: StaticString? = nil, ids: [String] = [], inFront: Bool = false) {
        ControllerMarks.shared.mark(
            self, NamedScreen(name.description, route: route?.description, ids: ids), coversTheOthers: inFront
        )
    }
}

/// The screens marked around a place in the view hierarchy. UIKit carries it as a trait, so a view
/// controller inside SwiftUI content can read the SwiftUI marks around it.
struct EnclosingScreens: UITraitDefinition {
    static let defaultValue: [UUID] = []
}

struct EnclosingScreensKey: UITraitBridgedEnvironmentKey {
    static let defaultValue: [UUID] = []

    static func read(from traitCollection: UITraitCollection) -> [UUID] {
        traitCollection[EnclosingScreens.self]
    }

    static func write(to mutableTraits: inout UIMutableTraits, value: [UUID]) {
        mutableTraits[EnclosingScreens.self] = value
    }
}

/// The transition in which a finger is moving one screen off another, if one is under way.
@MainActor
func transitionThatAFingerIsMoving() -> (any UIViewControllerTransitionCoordinator)? {
    func underway(in controller: UIViewController) -> (any UIViewControllerTransitionCoordinator)? {
        if let transition = controller.transitionCoordinator, transition.initiallyInteractive { return transition }
        return controller.children.lazy.compactMap(underway).first ?? controller.presentedViewController.flatMap(underway)
    }
    return UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .flatMap(\.windows)
        .compactMap(\.rootViewController)
        .lazy
        .compactMap(underway)
        .first
}

/// The marked view controllers. UIKit says nothing of a controller that comes or goes without a
/// method being replaced or a view being added to it, and Apple forbids adding one to some of its own.
/// So each mark is compared with what its controller shows, at the end of every turn of the main run loop.
@MainActor
final class ControllerMarks {
    static let shared = ControllerMarks()

    private struct WindowState: Equatable {
        let window: ObjectIdentifier
        let isHidden: Bool
    }

    private struct Mark {
        let id = UUID()
        weak var controller: UIViewController?
        var screen: NamedScreen
        var coversTheOthers: Bool
        var shownIn: WindowState?
        var around: [UUID] = []

        @MainActor var showsNow: WindowState? {
            controller?.viewIfLoaded?.window.map { WindowState(window: ObjectIdentifier($0), isHidden: $0.isHidden) }
        }
    }

    private final class SwiftUIMark {
        let id: UUID
        var around: [UUID] = []

        init(_ id: UUID) {
            self.id = id
        }
    }

    private var marks: [Mark] = []
    private let swiftUIMarksByView = NSMapTable<UIView, SwiftUIMark>.weakToStrongObjects()
    private var isLooking = false
    private var hasAChangeWithNoStepYet = false
    private var hasAMarkInANewPlace = false

    private lazy var looksAfterEveryTurn: Void = {
        let afterUIKitHasDrawn = CFIndex.max
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, afterUIKitHasDrawn) { _, _ in
            MainActor.assumeIsolated { ControllerMarks.shared.lookAtTheEndOfATurn() }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    }()

    func mark(_ controller: UIViewController, _ screen: NamedScreen, coversTheOthers: Bool) {
        _ = looksAfterEveryTurn
        if let index = marks.firstIndex(where: { $0.controller === controller }) {
            if marks[index].screen == screen, marks[index].coversTheOthers == coversTheOthers { return }
            marks[index].screen = screen
            marks[index].coversTheOthers = coversTheOthers
            if marks[index].shownIn != nil {
                hasAChangeWithNoStepYet = true
                FSLClient.shared.screenChanged(marks[index].id, to: screen, coversTheOthers: coversTheOthers)
            }
        } else {
            marks.append(Mark(controller: controller, screen: screen, coversTheOthers: coversTheOthers))
            hasAMarkInANewPlace = true
        }
        look()
    }

    func follow(_ view: UIView, ofTheSwiftUIMark id: UUID) {
        hasAMarkInANewPlace = true
        if swiftUIMarksByView.object(forKey: view) != nil { return }
        swiftUIMarksByView.setObject(SwiftUIMark(id), forKey: view)
    }

    /// Tells the client what changed since the last look. It adds no step: the next entry does, or
    /// the end of the turn. What a mark is inside is read only when a mark came, went or moved: this
    /// runs with every frame, and that reading is what takes time.
    func look() {
        if isLooking || marks.isEmpty { return }
        let isAllAsBefore = !hasAMarkInANewPlace && marks.allSatisfy { $0.controller != nil && $0.showsNow == $0.shownIn }
        if isAllAsBefore { return }
        hasAMarkInANewPlace = false
        isLooking = true
        defer { isLooking = false }
        let client = FSLClient.shared
        var isAFingerMoving: Bool?

        for index in marks.indices {
            guard let controller = marks[index].controller, let shownIn = marks[index].showsNow else {
                if marks[index].shownIn != nil {
                    marks[index].shownIn = nil
                    hasAChangeWithNoStepYet = true
                    client.screenDisappeared(marks[index].id)
                }
                continue
            }
            let isComing = marks[index].shownIn == nil
            if isComing {
                let waits = isAFingerMoving ?? (transitionThatAFingerIsMoving() != nil)
                isAFingerMoving = waits
                if waits { continue }
            }
            let around = controller.traitCollection[EnclosingScreens.self]
                + markedControllers(from: controller.parent ?? controller.presentingViewController)
            if around != marks[index].around {
                marks[index].around = around
                hasAChangeWithNoStepYet = true
                client.markIsInside(marks[index].id, around)
            }
            if shownIn != marks[index].shownIn {
                marks[index].shownIn = shownIn
                hasAChangeWithNoStepYet = true
                client.markIsInWindow(marks[index].id, shownIn.window, isHidden: shownIn.isHidden)
            }
            if isComing {
                client.screenAppeared(marks[index].id, marks[index].screen, coversTheOthers: marks[index].coversTheOthers)
            }
        }

        for mark in marks where mark.controller == nil {
            client.markStorageReleased(mark.id)
        }
        marks.removeAll { $0.controller == nil }
        tellWhichControllersTheSwiftUIMarksAreInside(client)
    }

    private func lookAtTheEndOfATurn() {
        look()
        if hasAChangeWithNoStepYet {
            hasAChangeWithNoStepYet = false
            FSLClient.shared.settleScreenChanges()
        }
    }

    private func tellWhichControllersTheSwiftUIMarksAreInside(_ client: FSLClient) {
        for case let view as UIView in swiftUIMarksByView.keyEnumerator().allObjects {
            guard view.window != nil, let mark = swiftUIMarksByView.object(forKey: view) else { continue }
            let nearest = sequence(first: view as UIResponder, next: \.next).lazy.compactMap { $0 as? UIViewController }.first
            let around = markedControllers(from: nearest)
            if around != mark.around {
                mark.around = around
                hasAChangeWithNoStepYet = true
                client.markIsInside(mark.id, around)
            }
        }
    }

    private func markedControllers(from controller: UIViewController?) -> [UUID] {
        sequence(first: controller, next: { $0?.parent ?? $0?.presentingViewController })
            .prefix { $0 != nil }
            .compactMap { around in marks.first { $0.controller === around }?.id }
    }
}
#endif
