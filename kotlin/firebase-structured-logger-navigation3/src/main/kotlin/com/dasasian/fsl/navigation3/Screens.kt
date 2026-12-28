@file:JvmName("FSLNavigation3")
@file:OptIn(InternalFslApi::class)

package com.dasasian.fsl.navigation3

import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.navigation3.runtime.NavEntry
import com.dasasian.fsl.InternalFslApi
import com.dasasian.fsl.NavigationLabels
import com.dasasian.fsl.RouterAccess
import java.util.Collections

/**
 * Names every screen of a `NavDisplay`: `screen`, `route` and `path`, and one `nav` step for each,
 * as `entryProvider = fslScreens(entryProvider { … })`. A serializable key is named by its serial
 * name, and every value of it without a default that is no list is in `path`, so a personal value
 * there is in the logs: leave it out with `adjust`. A key that is not serializable names nothing
 * unless `adjust` gives it a `screen`.
 *
 * @param adjust Is given what is known of a key and returns what to use, once for each screen
 *   shown. If it throws, what was known is used.
 */
public fun <T : Any> fslScreens(
    entryProvider: (T) -> NavEntry<T>,
    adjust: ((NavigationLabels, T) -> NavigationLabels)? = null,
): (T) -> NavEntry<T> = { key ->
    val entry = entryProvider(key)
    NavEntry(navEntry = entry) { shownKey -> NamedEntry(entry, shownKey, adjust) }
}

@Composable
private fun <T : Any> NamedEntry(entry: NavEntry<T>, key: T, adjust: ((NavigationLabels, T) -> NavigationLabels)?) {
    val ofTheKey = remember(key) { KeyNaming.labelsOf(key) }
    val labels = remember(key) { adjusted(ofTheKey, key, adjust) }
    if (labels.screen == null) {
        if (ofTheKey.screen == null) warnThatItNamesNothing(key.javaClass)
        entry.Content()
    } else {
        Layout({ entry.Content() }, RouterAccess.mark(Modifier, labels)) { measurables, constraints ->
            val placed = measurables.map { it.measure(constraints) }
            layout(placed.maxOfOrNull { it.width } ?: 0, placed.maxOfOrNull { it.height } ?: 0) {
                placed.forEach { it.place(0, 0) }
            }
        }
    }
}

private fun <T : Any> adjusted(
    ofTheKey: NavigationLabels,
    key: T,
    adjust: ((NavigationLabels, T) -> NavigationLabels)?,
): NavigationLabels {
    if (adjust == null) return ofTheKey
    return try {
        adjust(ofTheKey, key)
    } catch (failure: Exception) {
        warnThatAdjustThrew(failure)
        ofTheKey
    }
}

private val warnedOf: MutableSet<Class<*>> = Collections.synchronizedSet(HashSet())
private var hasWarnedOfAdjust = false

private fun warnThatItNamesNothing(key: Class<*>) {
    if (!warnedOf.add(key)) return
    Log.w("fsl", "[fsl] a screen has no name: its key ${key.name} is not serializable, and adjust gives it none")
}

private fun warnThatAdjustThrew(failure: Exception) {
    if (hasWarnedOfAdjust) return
    hasWarnedOfAdjust = true
    Log.w("fsl", "[fsl] adjust threw ${failure.javaClass.name}: what is known of the key is used")
}
