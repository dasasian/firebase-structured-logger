import SwiftUI

extension View {
    /// Names what this view shows as a screen while it is on show: the labels `screen`, `route` and
    /// `path`, and one `nav` step when it comes in front. The screen in front names the entries: one
    /// marked inside another, or else the one shown last. Mark a sheet's content where it is
    /// presented, and write `.sheet` before `.fslScreen`, so the sheet's screen is inside this one.
    /// `path` is `route` with each `:key` replaced, in order, by the next of `ids`.
    public func fslScreen(_ name: StaticString, route: StaticString? = nil, ids: [String] = []) -> some View {
        modifier(ScreenMark(screen: ScreenMark.Screen(name: name.description, route: route?.description, ids: ids)))
    }

    /// Adds `name` to the label `view` while this view is on show: a part of a screen, such as a
    /// card or a panel. It adds no step. A view under a sheet is still on show.
    public func fslView(_ name: StaticString) -> some View {
        modifier(ViewMark(name: name.description))
    }
}

private extension EnvironmentValues {
    @Entry var fslEnclosingScreens: [UUID] = []
    @Entry var fslEnclosingViews: [UUID] = []
}

private struct ScreenMark: ViewModifier {
    struct Screen: Equatable {
        let name: String
        let route: String?
        let ids: [String]
    }

    let screen: Screen
    @Environment(\.fslEnclosingScreens) private var enclosing
    @State private var id = UUID()

    private static var isAFingerMovingOneScreenOffAnother: Bool {
        func isUnderway(in controller: UIViewController) -> Bool {
            controller.transitionCoordinator?.initiallyInteractive == true
                || controller.children.contains(where: isUnderway)
                || controller.presentedViewController.map(isUnderway) == true
        }
        return UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .compactMap(\.rootViewController)
            .contains(where: isUnderway)
    }

    func body(content: Content) -> some View {
        content
            .environment(\.fslEnclosingScreens, enclosing + [id])
            .onAppear {
                FSLClient.shared.screenAppeared(
                    id, screen.name, route: screen.route, ids: screen.ids, enclosing: enclosing,
                    isOnlyPeeking: Self.isAFingerMovingOneScreenOffAnother
                )
            }
            .onChange(of: screen) { _, changed in
                FSLClient.shared.screenChanged(id, changed.name, route: changed.route, ids: changed.ids)
            }
            .onDisappear { FSLClient.shared.screenDisappeared(id) }
    }
}

private struct ViewMark: ViewModifier {
    let name: String
    @Environment(\.fslEnclosingViews) private var enclosing
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .environment(\.fslEnclosingViews, enclosing + [id])
            .onAppear { FSLClient.shared.viewAppeared(id, name, enclosing: enclosing) }
            .onDisappear { FSLClient.shared.viewDisappeared(id) }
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
