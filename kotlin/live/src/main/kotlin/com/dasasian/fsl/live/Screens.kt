package com.dasasian.fsl.live

import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.ui.NavDisplay
import com.dasasian.fsl.navigation2.fslScreens as fslScreensOfNavigation2
import com.dasasian.fsl.navigation3.fslScreens as fslScreensOfNavigation3
import kotlinx.serialization.Serializable

/** The router that names the screens of a run. */
internal enum class Router { NAVIGATION2, NAVIGATION3 }

@Serializable
internal data object Cart : NavKey

@Serializable
internal data class Checkout(val order: Int) : NavKey

/** The screen the visit is on. It outlives an activity, as the visit does. */
internal val screenOfTheVisit = mutableStateOf<NavKey?>(null)

@Composable
internal fun ScreensOfTheVisit(router: Router) {
    val screen = screenOfTheVisit.value ?: return
    when (router) {
        Router.NAVIGATION2 -> WithNavigation2(screen)
        Router.NAVIGATION3 -> WithNavigation3(screen)
    }
}

@Composable
private fun WithNavigation2(screen: NavKey) {
    val navigation = rememberNavController()
    fslScreensOfNavigation2(navigation)
    NavHost(navigation, startDestination = Cart) {
        composable<Cart> { BasicText("Cart") }
        composable<Checkout> { BasicText("Checkout") }
    }
    LaunchedEffect(screen) {
        if (screen == Cart) {
            navigation.popBackStack(Cart, inclusive = false)
        } else {
            navigation.navigate(screen) { launchSingleTop = true }
        }
    }
}

@Composable
private fun WithNavigation3(screen: NavKey) {
    NavDisplay(
        backStack = if (screen == Cart) listOf(Cart) else listOf(Cart, screen),
        onBack = {},
        entryProvider = fslScreensOfNavigation3(
            entryProvider {
                entry<Cart> { BasicText("Cart") }
                entry<Checkout> { BasicText("Checkout") }
            },
        ),
    )
}
