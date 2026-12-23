import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

extension View {
    /// Names what this view shows as a screen while it is on show: the labels `screen`, `route` and
    /// `path`, and one `nav` step when it comes in front. The screen in front names the entries: one
    /// marked inside another, or else the one shown last. Mark a sheet's content where it is
    /// presented; a screen that UIKit shows takes the same mark on its view controller. A screen in a
    /// hidden `UIWindow` does not count until the window is shown again.
    /// `path` is `route` with each `:key` replaced, in order, by the next of `ids`.
    ///
    /// `inFront` is for a screen that the app draws over all the others, such as a lock screen. While
    /// it is on show nothing that appears beneath it changes the screen. A
    /// screen marked inside it counts with it, also one in a sheet presented from inside the marked
    /// view. Of two, the one shown last wins.
    public func fslScreen(_ name: StaticString, route: StaticString? = nil, ids: [String] = [], inFront: Bool = false) -> some View {
        modifier(ScreenMark(screen: ScreenMark.Screen(
            name: name.description, route: route?.description, ids: ids, coversTheOthers: inFront
        )))
    }

    /// Adds `name` to the label `view` while this view is on show: a part of a screen, such as a
    /// card or a panel. It adds no step. A view under a sheet is still on show; one in a hidden
    /// `UIWindow` is not.
    public func fslView(_ name: StaticString) -> some View {
        modifier(ViewMark(name: name.description))
    }
}

private extension EnvironmentValues {
    #if canImport(UIKit)
    var fslEnclosingScreens: [UUID] {
        get { self[EnclosingScreensKey.self] }
        set { self[EnclosingScreensKey.self] = newValue }
    }
    #else
    @Entry var fslEnclosingScreens: [UUID] = []
    #endif
    @Entry var fslEnclosingViews: [UUID] = []
}

private final class MarkStorage {
    let id = UUID()
    var isKnownToTheClient = false

    deinit {
        if isKnownToTheClient { FSLClient.shared.markStorageReleased(id) }
    }
}

#if canImport(UIKit)
private final class WindowReportingView: UIView {
    private static let followsTheHidingOfEveryWindow: Void = {
        for (name, isHidden) in [(UIWindow.didBecomeHiddenNotification, true), (UIWindow.didBecomeVisibleNotification, false)] {
            _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { notification in
                guard let window = notification.object as? UIWindow else { return }
                FSLClient.shared.windowChanged(ObjectIdentifier(window), isHidden: isHidden)
            }
        }
    }()

    private let mark: MarkStorage

    init(_ mark: MarkStorage) {
        self.mark = mark
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("A mark is made in code")
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard let window else { return }
        Self.followsTheHidingOfEveryWindow
        mark.isKnownToTheClient = true
        ControllerMarks.shared.follow(self, ofTheSwiftUIMark: mark.id)
        FSLClient.shared.markIsInWindow(mark.id, ObjectIdentifier(window), isHidden: window.isHidden)
    }
}

private struct WindowReport: UIViewRepresentable {
    let mark: MarkStorage

    func makeUIView(context: Context) -> WindowReportingView {
        WindowReportingView(mark)
    }

    func updateUIView(_ view: WindowReportingView, context: Context) {}
}
#endif

private extension View {
    func reportingTheWindow(of mark: MarkStorage) -> some View {
        #if canImport(UIKit)
        background(WindowReport(mark: mark).frame(width: 0, height: 0).allowsHitTesting(false).accessibilityHidden(true))
        #else
        self
        #endif
    }
}

private struct ScreenMark: ViewModifier {
    struct Screen: Equatable {
        let name: String
        let route: String?
        let ids: [String]
        let coversTheOthers: Bool
    }

    let screen: Screen
    @Environment(\.fslEnclosingScreens) private var enclosing
    @State private var mark = MarkStorage()

    func body(content: Content) -> some View {
        content
            .environment(\.fslEnclosingScreens, enclosing + [mark.id])
            .reportingTheWindow(of: mark)
            .onAppear {
                #if canImport(UIKit)
                let swipe = transitionThatAFingerIsMoving()
                let isOnlyPeeking = swipe != nil
                #else
                let isOnlyPeeking = false
                #endif
                mark.isKnownToTheClient = true
                FSLClient.shared.screenAppeared(
                    mark.id, screen.name, route: screen.route, ids: screen.ids, enclosing: enclosing,
                    isOnlyPeeking: isOnlyPeeking, coversTheOthers: screen.coversTheOthers
                )
                #if canImport(UIKit)
                swipe?.animate(alongsideTransition: nil) { [id = mark.id] transition in
                    if !transition.isCancelled { FSLClient.shared.peekedScreenStayed(id) }
                }
                #endif
            }
            .onChange(of: screen) { _, changed in
                FSLClient.shared.screenChanged(
                    mark.id, changed.name, route: changed.route, ids: changed.ids, coversTheOthers: changed.coversTheOthers
                )
            }
            .onDisappear { FSLClient.shared.screenDisappeared(mark.id) }
    }
}

private struct ViewMark: ViewModifier {
    let name: String
    @Environment(\.fslEnclosingViews) private var enclosing
    @State private var mark = MarkStorage()

    func body(content: Content) -> some View {
        content
            .environment(\.fslEnclosingViews, enclosing + [mark.id])
            .reportingTheWindow(of: mark)
            .onAppear {
                mark.isKnownToTheClient = true
                FSLClient.shared.viewAppeared(mark.id, name, enclosing: enclosing)
            }
            .onDisappear { FSLClient.shared.viewDisappeared(mark.id) }
    }
}

extension Binding where Value: Sendable {
    /// This binding, for a control the person changes once for each choice, such as a `Toggle` or a
    /// `Picker`: each change the control makes adds the `action` step `name` and then sets the value.
    /// A change the app makes on its own adds nothing, and the new value is not recorded. Not for a
    /// `Slider`, a `Stepper` or a `TextField`, which set their value many times.
    public func fslAction(_ name: StaticString) -> Binding<Value> {
        Binding(
            get: { wrappedValue },
            set: { value, transaction in
                FSL.bc.action(name)
                self.transaction(transaction).wrappedValue = value
            }
        )
    }
}

func recording(_ name: StaticString, before action: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
    {
        FSL.bc.action(name)
        action()
    }
}

extension Button {
    /// SwiftUI's `Button` with a label the app draws, which adds the `action` step `name` and then
    /// runs `action`, so an error that `action` throws has the step in its trail. A disabled button
    /// adds nothing.
    public init(
        role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void, @ViewBuilder label: () -> Label
    ) {
        self.init(role: role, action: recording(name, before: action), label: label)
    }
}

extension Button where Label == Text {
    /// SwiftUI's `Button` with a title, which adds the `action` step `name` and then runs `action`.
    public init(
        _ titleKey: LocalizedStringKey, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(titleKey, role: role, action: recording(name, before: action))
    }

    /// SwiftUI's `Button` with a title, which adds the `action` step `name` and then runs `action`.
    @_disfavoredOverload
    public init(
        _ titleResource: LocalizedStringResource, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(titleResource, role: role, action: recording(name, before: action))
    }

    /// SwiftUI's `Button` with a title, which adds the `action` step `name` and then runs `action`.
    @_disfavoredOverload
    public init(
        _ title: some StringProtocol, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(title, role: role, action: recording(name, before: action))
    }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
    /// SwiftUI's `Button` with a title and a system image, which adds the `action` step `name` and then runs `action`.
    public init(
        _ titleKey: LocalizedStringKey, systemImage: String, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(titleKey, systemImage: systemImage, role: role, action: recording(name, before: action))
    }

    /// SwiftUI's `Button` with a title and a system image, which adds the `action` step `name` and then runs `action`.
    @_disfavoredOverload
    public init(
        _ titleResource: LocalizedStringResource, systemImage: String, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(titleResource, systemImage: systemImage, role: role, action: recording(name, before: action))
    }

    /// SwiftUI's `Button` with a title and a system image, which adds the `action` step `name` and then runs `action`.
    @_disfavoredOverload
    public init(
        _ title: some StringProtocol, systemImage: String, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(title, systemImage: systemImage, role: role, action: recording(name, before: action))
    }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
    /// SwiftUI's `Button` with a title and an image, which adds the `action` step `name` and then runs `action`.
    public init(
        _ titleKey: LocalizedStringKey, image: ImageResource, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(titleKey, image: image, role: role, action: recording(name, before: action))
    }

    /// SwiftUI's `Button` with a title and an image, which adds the `action` step `name` and then runs `action`.
    @_disfavoredOverload
    public init(
        _ titleResource: LocalizedStringResource, image: ImageResource, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(titleResource, image: image, role: role, action: recording(name, before: action))
    }

    /// SwiftUI's `Button` with a title and an image, which adds the `action` step `name` and then runs `action`.
    @_disfavoredOverload
    public init(
        _ title: some StringProtocol, image: ImageResource, role: ButtonRole? = nil, fslAction name: StaticString,
        action: @escaping @MainActor () -> Void
    ) {
        self.init(title, image: image, role: role, action: recording(name, before: action))
    }
}
