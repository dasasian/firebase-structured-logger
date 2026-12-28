@file:JvmName("FSLNavigation2")
@file:OptIn(InternalFslApi::class)

package com.dasasian.fsl.navigation2

import android.content.Context
import android.os.Bundle
import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import androidx.navigation.NavDestination
import com.dasasian.fsl.InternalFslApi
import com.dasasian.fsl.NavigationLabels
import com.dasasian.fsl.RouterAccess

/**
 * Names every screen of `navController`: `screen`, `route` and `path`, and one `nav` step for
 * each. Say it once, beside its `NavHost`. A serializable route is named by its serial name, a
 * route given as text by its pattern. Every required value of a route is in `path`, so a personal
 * value there is in the logs: leave it out with `adjust`.
 *
 * @param adjust Is given what the router says of a destination and returns what to use, once for
 *   each screen shown. If it throws, the router's answer is used.
 */
@Composable
public fun fslScreens(
    navController: NavController,
    adjust: ((NavigationLabels, NavBackStackEntry) -> NavigationLabels)? = null,
) {
    val context = LocalContext.current

    @Suppress("DEPRECATION")
    val enclosing = LocalLifecycleOwner.current
    val follower = remember(navController) { Follower(navController, context, enclosing) }
    follower.adjust = adjust
    DisposableEffect(follower) {
        follower.start()
        onDispose { follower.stop() }
    }
    LaunchedEffect(follower) {
        navController.visibleEntries.collect { follower.dropWhatIsNoLongerVisible() }
    }
}

/**
 * Follows the lifecycle of each destination: one that is resumed is shown, and stays shown until
 * the controller no longer shows it, under a dialog and in the background too.
 */
private class Follower(
    private val navController: NavController,
    private val context: Context,
    private val enclosing: LifecycleOwner,
) : NavController.OnDestinationChangedListener {
    var adjust: ((NavigationLabels, NavBackStackEntry) -> NavigationLabels)? = null

    private val followed = LinkedHashMap<NavBackStackEntry, LifecycleEventObserver>()
    private val shown = LinkedHashSet<NavBackStackEntry>()
    private val labels = HashMap<NavBackStackEntry, NavigationLabels>()
    private var awaited: NavBackStackEntry? = null

    fun start() = navController.addOnDestinationChangedListener(this)

    fun stop() {
        navController.removeOnDestinationChangedListener(this)
        await(null)
        followed.forEach { (entry, observer) -> entry.lifecycle.removeObserver(observer) }
        followed.clear()
        shown.forEach { RouterAccess.screenGone(it, context) }
        shown.clear()
        labels.clear()
    }

    override fun onDestinationChanged(controller: NavController, destination: NavDestination, arguments: Bundle?) {
        val entry = controller.currentBackStackEntry ?: return
        val isToCome = entry !in shown && labelsOf(entry).screen != null &&
            !entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
        await(entry.takeIf { isToCome })
        follow(entry)
        dropWhatIsNoLongerVisible()
    }

    fun dropWhatIsNoLongerVisible() {
        val visible = navController.visibleEntries.value
        visible.forEach(::follow)
        val current = navController.currentBackStackEntry
        shown.filter { it !in visible && it !== current }.forEach { entry ->
            shown.remove(entry)
            RouterAccess.screenGone(entry, context)
        }
    }

    private fun await(entry: NavBackStackEntry?) {
        val before = awaited
        awaited = entry
        if (entry != null) RouterAccess.screenAwaited(entry)
        if (before != null && before !== entry) RouterAccess.screenNoLongerAwaited(before)
    }

    private fun follow(entry: NavBackStackEntry) {
        if (entry in followed || entry.lifecycle.currentState == Lifecycle.State.DESTROYED) return
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> show(entry)
                Lifecycle.Event.ON_DESTROY -> forget(entry)
                else -> Unit
            }
        }
        followed[entry] = observer
        entry.lifecycle.addObserver(observer)
    }

    private fun show(entry: NavBackStackEntry) {
        if (awaited === entry) awaited = null
        val named = labelsOf(entry)
        if (named.screen == null || !shown.add(entry)) return
        RouterAccess.screenShown(entry, named, enclosing, context)
        dropWhatIsNoLongerVisible()
    }

    private fun forget(entry: NavBackStackEntry) {
        if (awaited === entry) await(null)
        followed.remove(entry)
        labels.remove(entry)
        if (shown.remove(entry)) RouterAccess.screenGone(entry, context)
    }

    private fun labelsOf(entry: NavBackStackEntry): NavigationLabels = labels.getOrPut(entry) {
        val ofTheRoute = routeLabels(entry)
        val adjustment = adjust ?: return@getOrPut ofTheRoute
        try {
            adjustment(ofTheRoute, entry)
        } catch (failure: Exception) {
            warnThatAdjustThrew(failure)
            ofTheRoute
        }
    }
}

@Suppress("DEPRECATION")
private fun routeLabels(entry: NavBackStackEntry): NavigationLabels {
    val route = entry.destination.route ?: return NavigationLabels()
    val arguments = entry.arguments
    fun valueOf(name: String): String? {
        if (arguments == null || !arguments.containsKey(name)) return null
        return textOf(arguments.get(name))
    }
    if (isGivenAsText(route, entry.destination.id)) {
        return RouterAccess.labelsOfRoute(null, route, ::valueOf)
    }
    val serialName = serialNameIn(route)
    return RouterAccess.labelsOfRoute(
        RouterAccess.nameOfSerial(serialName),
        RouterAccess.patternOfSerial(serialName) + route.substringBefore('?').removePrefix(serialName),
        ::valueOf,
    )
}

private fun textOf(value: Any?): String? = when (value) {
    null -> "null"
    is String, is Number, is Boolean, is Char -> value.toString()
    is Enum<*> -> value.name
    else -> null
}

/**
 * Navigation numbers a destination whose route is given as text by that text, and one with a
 * serializable route by its serializer.
 */
internal fun isGivenAsText(route: String, destinationId: Int): Boolean =
    destinationId == "android-app://androidx.navigation/$route".hashCode()

private val VALUES_AT_THE_END = Regex("(/\\{[^{}/]*\\})+$")

/** A serializable route's pattern is its serial name, then `/{name}` for each required value. */
internal fun serialNameIn(route: String): String = route.substringBefore('?').replace(VALUES_AT_THE_END, "")

private var hasWarnedOfAdjust = false

private fun warnThatAdjustThrew(failure: Exception) {
    if (hasWarnedOfAdjust) return
    hasWarnedOfAdjust = true
    Log.w("fsl", "[fsl] adjust threw ${failure.javaClass.name}: the router's own labels are used")
}
