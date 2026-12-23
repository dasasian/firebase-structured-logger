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
        let order: Int
        var isOnlyPeeking = false
    }

    private var screens: [UUID: Mark<NamedScreen>] = [:]
    private var views: [UUID: Mark<String>] = [:]
    private var namedByCall: (screen: NamedScreen, order: Int)?
    private var appearances = 0
    private var screenOfTheLastStep: NamedScreen?
    private var screenChangedAt: Date?

    var screenInFront: NamedScreen? {
        let onShow = screens.filter { !$0.value.isOnlyPeeking }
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
        let outsideInThenAsShown = views.values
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

    mutating func nameByCallAsAlreadyStepped(_ screen: NamedScreen) {
        appearances += 1
        namedByCall = (screen, appearances)
        screenOfTheLastStep = screenInFront
    }

    mutating func forgetTheNamedScreen() {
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
