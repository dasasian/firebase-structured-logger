package com.dasasian.fsl

internal data class NamedScreen(val name: String, val route: String? = null, val path: String? = null) {
    val stepData: Map<String, String>
        get() = buildMap {
            route?.let { put("route", it) }
            path?.let { put("path", it) }
        }

    companion object {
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
 * the ids of the marks it is inside.
 */
internal class Places {
    private class Mark<Value>(var value: Value, val enclosing: List<Any>, val order: Int, var coversTheOthers: Boolean = false)

    private class NamedByCall(val screen: NamedScreen, val order: Int)

    private val screens = LinkedHashMap<Any, Mark<NamedScreen>>()
    private val views = LinkedHashMap<Any, Mark<String>>()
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
            var candidates: Map<Any, Mark<NamedScreen>> = screens
            var named = namedByCall
            val cover = screens.entries.filter { it.value.coversTheOthers }.maxByOrNull { it.value.order }?.key
            if (cover != null) {
                candidates = screens.filter { it.key == cover || cover in it.value.enclosing }
                named = null
            }
            val screensWithAnotherInside = candidates.values.flatMapTo(HashSet()) { it.enclosing }
            val innermost = candidates.filterKeys { it !in screensWithAnotherInside }.values.map { NamedByCall(it.value, it.order) }
            return (innermost + listOfNotNull(named)).maxByOrNull { it.order }?.screen
        }

    val labels: Map<String, String?>
        get() {
            val screen = screenInFront
            return mapOf("screen" to screen?.name, "route" to screen?.route, "path" to screen?.path, "view" to viewNames)
        }

    private val viewNames: String?
        get() = views.values
            .map { view -> view.value to view.enclosing.mapNotNull { views[it]?.order } + view.order }
            .sortedWith { first, second -> compareOutsideIn(first.second, second.second) }
            .joinToString(" › ") { it.first }
            .ifEmpty { null }

    private fun compareOutsideIn(first: List<Int>, second: List<Int>): Int {
        for ((one, other) in first.zip(second)) if (one != other) return one.compareTo(other)
        return first.size.compareTo(second.size)
    }

    fun showScreen(id: Any, screen: NamedScreen, enclosing: List<Any>, coversTheOthers: Boolean, atMillis: Long) {
        screens[id] = Mark(screen, enclosing, ++appearances, coversTheOthers)
        screenChangedAt = atMillis
    }

    fun changeScreen(id: Any, screen: NamedScreen, coversTheOthers: Boolean, atMillis: Long) {
        val mark = screens[id] ?: return
        mark.value = screen
        mark.coversTheOthers = coversTheOthers
        screenChangedAt = atMillis
    }

    fun hideScreen(id: Any, atMillis: Long) {
        if (screens.remove(id) != null) screenChangedAt = atMillis
    }

    fun showView(id: Any, name: String, enclosing: List<Any>) {
        views[id] = Mark(name, enclosing, ++appearances)
    }

    fun hideView(id: Any) {
        views.remove(id)
    }

    /**
     * Returns whether the named screen is in front, so that it is a step now. Under a screen that
     * covers the others it is one only once that screen has gone.
     */
    fun nameByCallAsAlreadyStepped(screen: NamedScreen): Boolean {
        namedByCall = NamedByCall(screen, ++appearances)
        screenOfTheLastStep = screenInFront
        return screens.values.none { it.coversTheOthers }
    }

    fun forgetEveryScreenAndView() {
        screens.clear()
        views.clear()
        namedByCall = null
        screenOfTheLastStep = null
        screenChangedAt = null
    }

    /** A screen that came in front since the last call, and when it did. */
    fun takeNewScreenInFront(): Pair<NamedScreen, Long>? {
        val changedAt = screenChangedAt ?: return null
        screenChangedAt = null
        val front = screenInFront
        if (front == screenOfTheLastStep) return null
        screenOfTheLastStep = front
        return front?.let { it to changedAt }
    }
}
