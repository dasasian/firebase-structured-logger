@file:JvmName("FSLMarks")

package com.dasasian.fsl

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import com.dasasian.fsl.android.ScreenMarkElement
import com.dasasian.fsl.android.ViewMarkElement

/**
 * A place the person is in: the labels `screen`, `route` and `path`, and one `nav` step. The one
 * shown last names the entry, of one inside another the innermost, and the one beneath is in front
 * again when it goes. Mark the container that fills the screen: a mark counts while some of it can
 * be seen, so one of no size, or one scrolled out of sight, does not. In a navigation library it
 * counts once the transition to it has ended.
 *
 * `name` and `route` are fixed in the code: they must hold no id and no person's data.
 *
 * @param route The pattern of the place, such as `/orders/:id`.
 * @param ids The values of the route's `:keys`, in order, which make the `path`.
 * @param inFront For a screen drawn over everything, such as a lock screen. While it is on show
 *   it is in front, whatever is marked beneath it or in a dialog; a screen inside it counts with
 *   it. A dialog over it names the entry only with `inFront` too.
 */
public fun Modifier.fslScreen(
    name: String,
    route: String? = null,
    ids: List<String> = emptyList(),
    inFront: Boolean = false,
): Modifier = this then ScreenMarkElement(NamedScreen.of(name, route, ids), coversTheOthers = inFront)

/**
 * A part of a screen, such as a sheet or a card: the label `view` only, never a step. It is in
 * the label while some of it can be seen. A view inside another is written after it.
 */
public fun Modifier.fslView(name: String): Modifier = this then ViewMarkElement(name)

/**
 * The function for a control that runs `action`: `onClick = fslAction("tap_pay") { pay() }`. It
 * adds the `action` step and then runs `action`, so an error thrown there has the step in its
 * trail. It is the same function at each recomposition that hands it the same `action`, so it
 * makes no control recompose that the lambda alone would not. Outside a composable, call
 * `FSL.bc.action` first. `name` is fixed in the code: it must hold no id and no person's data.
 */
@Composable
public fun fslAction(name: String, action: () -> Unit): () -> Unit =
    remember(name, action) {
        {
            FSL.bc.action(name)
            action()
        }
    }

/**
 * As the other `fslAction`, for a control that hands over a value, such as
 * `onCheckedChange = fslAction("save_card") { isOn -> save(isOn) }`. Name the value: a lambda
 * that does not, with `it` or without, is taken as the other one's and does not compile. The value
 * is not recorded. Only for a value that changes once for each choice: a slider or a text field
 * would fill the trail.
 */
@Composable
public fun <T> fslAction(name: String, action: (T) -> Unit): (T) -> Unit =
    remember(name, action) {
        { value: T ->
            FSL.bc.action(name)
            action(value)
        }
    }
