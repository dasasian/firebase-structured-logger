import Foundation

struct NamedScreen: Equatable, Sendable {
    let name: String
    let route: String?
    let path: String?

    init(_ name: String, route: String?, ids: [String]) {
        self.name = name
        self.route = route
        var idsLeft = ids[...]
        path = route?
            .split(separator: "/", omittingEmptySubsequences: false)
            .map { segment in segment.hasPrefix(":") ? idsLeft.popFirst() ?? String(segment) : String(segment) }
            .joined(separator: "/")
    }

    var stepData: [String: String] {
        var data: [String: String] = [:]
        data["route"] = route
        data["path"] = path
        return data
    }
}

struct Places {
    private struct Mark<Value> {
        var value: Value
        let enclosing: [UUID]
        var order: Int
        var isOnlyPeeking = false
    }

    private struct WindowOfAMark {
        let window: ObjectIdentifier
        var isHidden: Bool
    }

    private var screens: [UUID: Mark<NamedScreen>] = [:]
    private var views: [UUID: Mark<String>] = [:]
    private var windowsOfMarks: [UUID: WindowOfAMark] = [:]
    private var namedByCall: (screen: NamedScreen, order: Int)?
    private var appearances = 0
    private var screenOfTheLastStep: NamedScreen?
    private var screenChangedAt: Date?

    var screenInFront: NamedScreen? {
        let onShow = screens.filter { !$0.value.isOnlyPeeking && !isInAHiddenWindow($0.key) }
        let screensWithAnotherInside = Set(onShow.values.flatMap(\.enclosing))
        let innermost = onShow.filter { !screensWithAnotherInside.contains($0.key) }.values.map { (screen: $0.value, order: $0.order) }
        return (innermost + [namedByCall].compactMap { $0 }).max { $0.order < $1.order }?.screen
    }

    var labels: FSL.Labels {
        let screen = screenInFront
        var labels: FSL.Labels = [:]
        labels.updateValue(screen?.name, forKey: "screen")
        labels.updateValue(screen?.route, forKey: "route")
        labels.updateValue(screen?.path, forKey: "path")
        labels.updateValue(viewNames, forKey: "view")
        return labels
    }

    private var viewNames: String? {
        let outsideInThenAsShown = views
            .filter { !isInAHiddenWindow($0.key) }
            .values
            .map { view in (name: view.value, place: view.enclosing.compactMap { views[$0]?.order } + [view.order]) }
            .sorted { $0.place.lexicographicallyPrecedes($1.place) }
        return outsideInThenAsShown.isEmpty ? nil : outsideInThenAsShown.map(\.name).joined(separator: " › ")
    }

    mutating func showScreen(_ id: UUID, _ screen: NamedScreen, enclosing: [UUID], isOnlyPeeking: Bool, at time: Date) {
        appearances += 1
        screens[id] = Mark(value: screen, enclosing: enclosing, order: appearances, isOnlyPeeking: isOnlyPeeking)
        screenChangedAt = time
    }

    mutating func changeScreen(_ id: UUID, to screen: NamedScreen, at time: Date) {
        screens[id]?.value = screen
        screenChangedAt = time
    }

    mutating func hideScreen(_ id: UUID, at time: Date) {
        let gone = screens.removeValue(forKey: id)
        if gone?.isOnlyPeeking == false {
            for other in screens.keys {
                screens[other]?.isOnlyPeeking = false
            }
        }
        screenChangedAt = time
    }

    mutating func showView(_ id: UUID, _ name: String, enclosing: [UUID]) {
        appearances += 1
        views[id] = Mark(value: name, enclosing: enclosing, order: appearances)
    }

    mutating func hideView(_ id: UUID) {
        views[id] = nil
    }

    mutating func endMark(_ id: UUID, at time: Date) {
        if screens[id] != nil { hideScreen(id, at: time) }
        hideView(id)
        windowsOfMarks[id] = nil
    }

    mutating func placeMark(_ id: UUID, in window: ObjectIdentifier, isHidden: Bool, at time: Date) {
        let wasHidden = isInAHiddenWindow(id)
        windowsOfMarks[id] = WindowOfAMark(window: window, isHidden: isHidden)
        if wasHidden != isHidden { changeVisibility(of: [id], isHidden: isHidden, at: time) }
    }

    mutating func changeWindow(_ window: ObjectIdentifier, isHidden: Bool, at time: Date) {
        let changed = windowsOfMarks.filter { $0.value.window == window && $0.value.isHidden != isHidden }.map(\.key)
        for id in changed {
            windowsOfMarks[id]?.isHidden = isHidden
        }
        changeVisibility(of: changed, isHidden: isHidden, at: time)
    }

    private func isInAHiddenWindow(_ id: UUID) -> Bool {
        windowsOfMarks[id]?.isHidden == true
    }

    private mutating func changeVisibility(of ids: [UUID], isHidden: Bool, at time: Date) {
        if !isHidden { countAsShownNow(ids) }
        if ids.contains(where: { screens[$0] != nil }) { screenChangedAt = time }
    }

    private mutating func countAsShownNow(_ ids: [UUID]) {
        let inTheOrderTheyHad = ids
            .compactMap { id in (screens[id]?.order ?? views[id]?.order).map { (id: id, order: $0) } }
            .sorted { $0.order < $1.order }
        for (id, _) in inTheOrderTheyHad {
            appearances += 1
            screens[id]?.order = appearances
            views[id]?.order = appearances
        }
    }

    mutating func nameByCallAsAlreadyStepped(_ screen: NamedScreen) {
        appearances += 1
        namedByCall = (screen, appearances)
        screenOfTheLastStep = screenInFront
    }

    mutating func forgetEveryScreenAndView() {
        screens = [:]
        views = [:]
        namedByCall = nil
        screenOfTheLastStep = nil
        screenChangedAt = nil
    }

    mutating func takeNewScreenInFront() -> (NamedScreen, Date)? {
        guard let changedAt = screenChangedAt else { return nil }
        screenChangedAt = nil
        let front = screenInFront
        if front == screenOfTheLastStep { return nil }
        screenOfTheLastStep = front
        return front.map { ($0, changedAt) }
    }
}
