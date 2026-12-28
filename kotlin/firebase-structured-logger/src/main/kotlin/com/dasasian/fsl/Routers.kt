package com.dasasian.fsl

import android.content.Context
import androidx.compose.ui.Modifier
import androidx.lifecycle.LifecycleOwner
import com.dasasian.fsl.android.ScreenMarkElement
import com.dasasian.fsl.android.activity
import com.dasasian.fsl.android.isBeingMadeAnew

/**
 * What a router says of a screen: the labels `screen`, `route` and `path`. A router's `adjust` is
 * given these and returns the ones to use. With no `screen`, the router names nothing.
 *
 * `screen` and `route` become part of a `nav` step, so they must hold no id and no person's data.
 */
public data class NavigationLabels(
    val screen: String? = null,
    val route: String? = null,
    val path: String? = null,
)

/** What the router libraries ask of the logger. */
@InternalFslApi
public object RouterAccess {
    /**
     * The labels of a route. `pattern` holds each value the path takes as `{name}`; a value
     * that `valueOf` does not give stays `:name` in the path. With no `name`, the screen is the
     * pattern.
     */
    public fun labelsOfRoute(name: String?, pattern: String, valueOf: (String) -> String?): NavigationLabels =
        RouteNaming.labels(name, pattern, valueOf)

    /** The name of a serializable route or key: its serial name without the package. */
    public fun nameOfSerial(serialName: String): String = RouteNaming.nameOfSerial(serialName)

    /** The pattern of a serializable route or key, with no values yet. */
    public fun patternOfSerial(serialName: String): String = RouteNaming.patternOfSerial(serialName)

    /** The router's next screen is to come, so its last one stays until then. */
    public fun screenAwaited(id: Any) {
        FSLClient.shared.routerScreenAwaited(id)
    }

    public fun screenNoLongerAwaited(id: Any) {
        FSLClient.shared.routerScreenNoLongerAwaited(id)
    }

    /**
     * `id` is the screen's lifecycle owner, and `enclosing` the one the router itself is shown in,
     * so that a router inside a screen of another names the entry.
     */
    public fun screenShown(id: LifecycleOwner, labels: NavigationLabels, enclosing: LifecycleOwner, context: Context) {
        val screen = NamedScreen.of(labels) ?: return
        FSLClient.shared.screenAppeared(id, screen, listOf(enclosing), window = context.activity(), isOfRouter = true)
    }

    public fun screenGone(id: LifecycleOwner, context: Context) {
        if (context.activity()?.isBeingMadeAnew == true) {
            FSLClient.shared.markIsLeaving(id)
        } else {
            FSLClient.shared.screenDisappeared(id)
        }
    }

    /** The mark of a router's screen, for a router whose screens can be wrapped. */
    public fun mark(modifier: Modifier, labels: NavigationLabels): Modifier {
        val screen = NamedScreen.of(labels) ?: return modifier
        return modifier then ScreenMarkElement(screen, coversTheOthers = false, isOfRouter = true)
    }
}
