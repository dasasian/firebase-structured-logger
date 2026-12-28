package com.dasasian.fsl

internal data class NamedScreen(val name: String, val route: String? = null, val path: String? = null) {
    val stepData: Map<String, String>
        get() = buildMap {
            route?.let { put("route", it) }
            path?.let { put("path", it) }
        }

    companion object {
        fun of(labels: NavigationLabels): NamedScreen? =
            labels.screen?.let { NamedScreen(it, labels.route, labels.path) }

        /** `path` is `route` with each `:key` replaced by the next of `ids`. */
        fun of(name: String, route: String?, ids: List<String>): NamedScreen {
            val idsLeft = ArrayDeque(ids)
            val path = route?.split("/")?.joinToString("/") { segment ->
                if (segment.startsWith(":")) idsLeft.removeFirstOrNull() ?: segment else segment
            }
            return NamedScreen(name, route, path)
        }
    }
}

/**
 * The screens and views the app has on show. A mark is told apart by its `id`. `enclosing` holds
 * the ids of the marks it is inside, and `window` what shows it, an activity on Android. The marks
 * of a window that is covered do not count until it is shown again.
 */
internal class Places {
    private class Mark<Value>(
        var value: Value,
        val enclosing: List<Any>,
        var order: Int,
        var window: Any?,
        var coversTheOthers: Boolean = false,
        val isOfRouter: Boolean = false,
        val owner: Any? = null,
    ) {
        var isLeaving = false
        var hasLeftItsRouter = false
    }

    private class NamedByCall(val screen: NamedScreen, val order: Int)

    private val screens = LinkedHashMap<Any, Mark<NamedScreen>>()
    private val views = LinkedHashMap<Any, Mark<String>>()
    private val coveredWindows = HashSet<Any>()
    private val awaitedOfRouters = HashSet<Any>()
    private var namedByCall: NamedByCall? = null
    private var appearances = 0
    private var screenOfTheLastStep: NamedScreen? = null
    private var screenChangedAt: Long? = null

    /**
     * The innermost screen, and of several the one shown last. Under a screen that covers the
     * others, only that one and what is marked inside it count.
     */
    val screenInFront: NamedScreen?
        get() {
            val onShow = screens.filterValues { isOnShow(it) }
            var candidates = onShow
            var named = namedByCall
            val cover = onShow.entries.filter { it.value.coversTheOthers }.maxByOrNull { it.value.order }?.key
            if (cover != null) {
                candidates = onShow.filter { it.key == cover || cover in it.value.enclosing }
                named = null
            }
            val screensWithAnotherInside = candidates.values.flatMapTo(HashSet()) { it.enclosing }
            val innermost = candidates
                .filter { (id, mark) -> id !in screensWithAnotherInside && mark.owner.let { it == null || it !in screensWithAnotherInside } }
                .values.map { NamedByCall(it.value, it.order) }
            return (innermost + listOfNotNull(named)).maxByOrNull { it.order }?.screen
        }

    val labels: Map<String, String?>
        get() {
            val screen = screenInFront
            return mapOf("screen" to screen?.name, "route" to screen?.route, "path" to screen?.path, "view" to viewNames)
        }

    private val viewNames: String?
        get() = views.values
            .filter { isOnShow(it) }
            .map { view -> view.value to view.enclosing.mapNotNull { views[it]?.order } + view.order }
            .sortedWith { first, second -> compareOutsideIn(first.second, second.second) }
            .joinToString(" › ") { it.first }
            .ifEmpty { null }

    private fun compareOutsideIn(first: List<Int>, second: List<Int>): Int {
        for ((one, other) in first.zip(second)) if (one != other) return one.compareTo(other)
        return first.size.compareTo(second.size)
    }

    private fun isOnShow(mark: Mark<*>): Boolean = mark.window.let { it == null || it !in coveredWindows }

    /**
     * A mark that is leaving, with the same content, is taken to be this one come back, and this
     * one takes its place in the order.
     */
    fun showScreen(
        id: Any,
        screen: NamedScreen,
        enclosing: List<Any>,
        coversTheOthers: Boolean,
        atMillis: Long,
        window: Any? = null,
        isOfRouter: Boolean = false,
        owner: Any? = null,
    ) {
        if (isOfRouter) {
            awaitedOfRouters.remove(id)
            screens.values.removeAll { it.hasLeftItsRouter }
        }
        val order = takeOrderOfLeaving(screens) { it.value == screen && it.coversTheOthers == coversTheOthers }
        screens[id] = Mark(screen, enclosing, order, window, coversTheOthers, isOfRouter, owner)
        screenChangedAt = atMillis
    }

    fun awaitRouterScreen(id: Any) {
        awaitedOfRouters.add(id)
    }

    fun stopAwaitingRouterScreen(id: Any) {
        awaitedOfRouters.remove(id)
    }

    /** What a router no longer shows goes now, unless its next screen is still to come. */
    fun forgetScreensThatLeftTheirRouter(atMillis: Long) {
        if (awaitedOfRouters.isEmpty() && screens.values.removeAll { it.hasLeftItsRouter }) screenChangedAt = atMillis
    }

    private fun isOfOrInsideARouter(mark: Mark<*>): Boolean =
        mark.isOfRouter || screens.any { (id, screen) ->
            screen.isOfRouter && (id in mark.enclosing || screen.owner?.let { it in mark.enclosing } == true)
        }

    fun changeScreen(id: Any, screen: NamedScreen, coversTheOthers: Boolean, atMillis: Long) {
        val mark = screens[id] ?: return
        mark.value = screen
        mark.coversTheOthers = coversTheOthers
        screenChangedAt = atMillis
    }

    /** A router's screen, and one inside it, stays until [forgetScreensThatLeftTheirRouter]. */
    fun hideScreen(id: Any, atMillis: Long) {
        val mark = screens[id] ?: return
        if (isOfOrInsideARouter(mark) && isOnShow(mark)) {
            mark.hasLeftItsRouter = true
            mark.window = null
        } else {
            screens.remove(id)
            screenChangedAt = atMillis
        }
    }

    fun showView(id: Any, name: String, enclosing: List<Any>, window: Any? = null) {
        views[id] = Mark(name, enclosing, takeOrderOfLeaving(views) { it.value == name }, window)
    }

    fun changeView(id: Any, name: String) {
        views[id]?.value = name
    }

    fun hideView(id: Any) {
        views.remove(id)
    }

    private fun <Value> takeOrderOfLeaving(marks: MutableMap<Any, Mark<Value>>, isTheSame: (Mark<Value>) -> Boolean): Int {
        val left = marks.entries.firstOrNull { it.value.isLeaving && isTheSame(it.value) } ?: return ++appearances
        marks.remove(left.key)
        return left.value.order
    }

    /**
     * Keeps a mark whose window is being made anew until the same mark is shown again, or until
     * [forgetLeavingMarks]. One in a covered window does not count and is removed at once.
     */
    fun keepUntilShownAgain(id: Any) {
        keepUntilShownAgain(screens, id)
        keepUntilShownAgain(views, id)
    }

    private fun <Value> keepUntilShownAgain(marks: MutableMap<Any, Mark<Value>>, id: Any) {
        val mark = marks[id] ?: return
        if (!isOnShow(mark)) {
            marks.remove(id)
            return
        }
        mark.isLeaving = true
        mark.window = null
    }

    val hasLeavingMarks: Boolean
        get() = screens.values.any { it.isLeaving } || views.values.any { it.isLeaving }

    fun forgetLeavingMarks(atMillis: Long) {
        if (screens.values.removeAll { it.isLeaving }) screenChangedAt = atMillis
        views.values.removeAll { it.isLeaving }
    }

    fun coverWindow(window: Any, atMillis: Long) {
        if (coveredWindows.add(window)) screenChangedAt = atMillis
    }

    /** Its marks count as shown at this moment, in the order they had among themselves. */
    fun showWindowAgain(window: Any, atMillis: Long) {
        if (!coveredWindows.remove(window)) return
        (screens.values + views.values).filter { it.window == window }.sortedBy { it.order }.forEach { it.order = ++appearances }
        screenChangedAt = atMillis
    }

    fun forgetWindow(window: Any) {
        coveredWindows.remove(window)
    }

    /**
     * Returns whether the named screen is in front, so that it is a step now. Under a screen that
     * covers the others it is one only once that screen has gone.
     */
    fun nameByCallAsAlreadyStepped(screen: NamedScreen): Boolean {
        namedByCall = NamedByCall(screen, ++appearances)
        screenOfTheLastStep = screenInFront
        return screens.values.none { it.coversTheOthers && isOnShow(it) }
    }

    fun forgetEveryScreenAndView() {
        screens.clear()
        views.clear()
        coveredWindows.clear()
        awaitedOfRouters.clear()
        namedByCall = null
        screenOfTheLastStep = null
        screenChangedAt = null
    }

    /** A screen that came in front since the last call, and when it did. */
    fun takeNewScreenInFront(): Pair<NamedScreen, Long>? {
        if (screenChangedAt == null) return null
        val next = newScreenNotYetTaken()
        screenChangedAt = null
        screenOfTheLastStep = screenInFront
        return next
    }

    fun newScreenNotYetTaken(): Pair<NamedScreen, Long>? {
        val changedAt = screenChangedAt ?: return null
        val front = screenInFront
        return if (front == screenOfTheLastStep) null else front?.let { it to changedAt }
    }
}
