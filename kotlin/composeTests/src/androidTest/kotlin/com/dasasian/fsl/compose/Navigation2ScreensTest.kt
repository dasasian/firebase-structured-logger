package com.dasasian.fsl.compose

import android.content.Intent
import android.net.Uri
import androidx.activity.BackEventCompat
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.dialog
import androidx.navigation.compose.navigation
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navDeepLink
import androidx.test.core.app.ActivityScenario
import com.dasasian.fsl.NavigationLabels
import com.dasasian.fsl.fslScreen
import com.dasasian.fsl.navigation2.fslScreens
import org.junit.Assert.assertEquals
import org.junit.Test

private const val ORDER = "/order/:id"

@OptIn(ExperimentalMaterial3Api::class)
class Navigation2ScreensTest : MarkTestCase() {
    private lateinit var navigation: NavHostController
    private var isMarkedInside by mutableStateOf(false)
    private var isSheetShown by mutableStateOf(false)

    @Composable
    private fun Host(
        start: String = "home",
        adjust: ((NavigationLabels, NavBackStackEntry) -> NavigationLabels)? = null,
        more: NavGraphBuilder.() -> Unit = {},
    ) {
        navigation = rememberNavController()
        fslScreens(navigation, adjust)
        NavHost(navigation, startDestination = start) {
            composable("home") {
                BasicText("home")
                if (isSheetShown) {
                    ModalBottomSheet(onDismissRequest = {}) { BasicText("sheet", Modifier.fslScreen("Sheet")) }
                }
            }
            composable("order/{id}", deepLinks = listOf(navDeepLink { uriPattern = "fsltest://app/order/{id}" })) {
                BasicText("order")
                if (isMarkedInside) Box(Modifier.size(100.dp).fslScreen("Inner")) { BasicText("inner") }
            }
            composable("account") { BasicText("account") }
            composable("file-{id}.pdf?page={page}") { BasicText("file") }
            composable("gate") {
                BasicText("gate")
                LaunchedEffect(Unit) { navigation.navigate("account") { popUpTo("gate") { inclusive = true } } }
            }
            dialog("confirm/{id}") { BasicText("confirm") }
            navigation(startDestination = "cart", route = "shop") {
                composable("cart") { BasicText("cart") }
            }
            more()
        }
    }

    private fun go(route: String) {
        onMain { navigation.navigate(route) }
        letItSettle()
    }

    private fun back() {
        onMain { navigation.popBackStack() }
        letItSettle()
    }

    private fun started(content: @Composable () -> Unit = { Host() }, test: (ActivityScenario<FirstActivity>) -> Unit) {
        launch(content).use {
            letItSettle()
            test(it)
        }
    }

    @Test
    fun eachDestinationShownIsOneStepAlsoWithAnotherId() = started {
        assertEquals(Triple("/home", "/home", "/home"), place())
        go("order/1")
        assertEquals(Triple(ORDER, ORDER, "/order/1"), place())
        go("order/2")
        assertEquals("/order/2", label("path"))
        back()
        assertEquals("/order/1", label("path"))
        back()
        assertEquals(listOf("/home", ORDER, ORDER, ORDER, "/home"), screenSteps())
    }

    @Test
    fun aDestinationThatTakesAnotherIdInItsPlaceIsOneStep() = started {
        go("order/1")
        onMain { navigation.navigate("order/2") { launchSingleTop = true } }
        letItSettle()
        assertEquals("/order/2", label("path"))
        assertEquals(listOf("/home", ORDER, ORDER), screenSteps())
    }

    @Test
    fun aDestinationThatIsPoppedToAndPastIsNoStep() = started {
        go("order/1")
        go("account")
        onMain { navigation.navigate("cart") { popUpTo("home") { inclusive = true } } }
        letItSettle()
        assertEquals(listOf("/home", ORDER, "/account", "/cart"), screenSteps())
    }

    @Test
    fun aTabComesBackWithItsStateAsOneStepAndNeverWithNoScreen() = started {
        fun tab(route: String) {
            onMain {
                navigation.navigate(route) {
                    popUpTo(navigation.graph.findStartDestination().id) { saveState = true }
                    launchSingleTop = true
                    restoreState = true
                }
            }
            letItSettle()
        }
        val seen = screensFromNow()
        tab("account")
        tab("account")
        tab("home")
        tab("account")
        tab("account")
        assertEquals(listOf("/home", "/account", "/home", "/account"), screenSteps())
        assertEquals(listOf("/home", "/account"), seen().filterNotNull())
        assertEquals(false, null in seen())
    }

    @Test
    fun aBackGestureThatIsTakenBackAddsNoStep() = started { scenario ->
        go("account")
        fun beginTheGesture() {
            scenario.onActivity { it.onBackPressedDispatcher.dispatchOnBackStarted(backEvent(0f)) }
            for (part in 1..5) {
                scenario.onActivity { it.onBackPressedDispatcher.dispatchOnBackProgressed(backEvent(part / 10f)) }
                letItSettle(100)
            }
        }
        beginTheGesture()
        letItSettle()
        scenario.onActivity { it.onBackPressedDispatcher.dispatchOnBackCancelled() }
        letItSettle()
        assertEquals("/account", screen)
        assertEquals(listOf("/home", "/account"), screenSteps())
        beginTheGesture()
        scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        awaitEquals("/home") { screen }
        assertEquals(listOf("/home", "/account", "/home"), screenSteps())
    }

    @Test
    fun ofARedirectOnlyTheDestinationIsAStep() = started {
        go("gate")
        assertEquals("/account", screen)
        assertEquals(listOf("/home", "/account"), screenSteps())
    }

    @Test
    fun aRedirectFromTheFirstDestination() = started({ Host(start = "gate") }) {
        assertEquals("/account", screen)
        val steps = if (RESUMES_THE_FIRST_DESTINATION_AT_ONCE) listOf("/gate", "/account") else listOf("/account")
        assertEquals(steps, screenSteps())
    }

    @Test
    fun anActivityMadeAnewAddsNoStep() = started { scenario ->
        go("order/1")
        scenario.recreate()
        letItSettle()
        assertEquals("/order/1", label("path"))
        back()
        assertEquals(listOf("/home", ORDER, "/home"), screenSteps())
    }

    @Test
    fun aDialogDestinationIsAScreenOverTheOneBeneath() = started {
        go("order/1")
        isMarkedInside = true
        letItSettle()
        assertEquals("Inner", screen)
        go("confirm/7")
        assertEquals("/confirm/7", label("path"))
        back()
        assertEquals("Inner", screen)
        assertEquals(listOf("/home", ORDER, "Inner", "/confirm/:id", "Inner"), screenSteps())
    }

    @Test
    fun aMarkInsideADestinationNamesTheEntry() = started {
        go("order/1")
        isMarkedInside = true
        letItSettle()
        assertEquals("Inner", screen)
        isMarkedInside = false
        letItSettle()
        assertEquals("/order/1", label("path"))
        isMarkedInside = true
        letItSettle()
        go("account")
        assertEquals(listOf("/home", ORDER, "Inner", ORDER, "Inner", "/account"), screenSteps())
    }

    @Test
    fun aSheetOverADestinationNamesTheEntry() = started {
        isSheetShown = true
        letItSettle()
        assertEquals("Sheet", screen)
        isSheetShown = false
        letItSettle()
        assertEquals(listOf("/home", "Sheet", "/home"), screenSteps())
    }

    @Test
    fun theBackgroundAndTheReturnAddNoStep() = started {
        go("order/1")
        goHome()
        letItSettle()
        assertEquals("/order/1", label("path"))
        comeBack()
        letItSettle()
        assertEquals(listOf("/home", ORDER), screenSteps())
    }

    @Test
    fun aDeepLinkShowsItsDestinationOnly() {
        FirstActivity.content = { Host() }
        val link = Intent(Intent.ACTION_VIEW, Uri.parse("fsltest://app/order/9"), context, FirstActivity::class.java)
        ActivityScenario.launch<FirstActivity>(link).use {
            letItSettle()
            assertEquals("/order/9", label("path"))
            assertEquals(listOf(ORDER), screenSteps())
        }
    }

    @Test
    fun aValueInsideASegmentIsFilledAndEncodedAndTheQueryIsLeftOut() = started {
        go("file-a%20b%40c.pdf?page=2")
        assertEquals(Triple("/file-:id.pdf", "/file-:id.pdf", "/file-a%20b%40c.pdf"), place())
    }

    @Test
    fun adjustNamesADestinationAndLeavesOutAValue() = started({
        Host(adjust = { labels, entry ->
            if (entry.destination.route == "order/{id}") labels.copy(screen = "Order", path = null) else labels
        })
    }) {
        go("order/1")
        assertEquals(Triple("Order", ORDER, null), place())
        assertEquals(listOf("/home", "Order"), screenSteps())
    }

    @Test
    fun anAdjustThatGivesNoScreenNamesNothingAndOneThatThrowsIsPassedOver() = started({
        Host(adjust = { labels, entry ->
            when (entry.destination.route) {
                "home" -> error("broken")
                "account" -> NavigationLabels()
                else -> labels
            }
        })
    }) {
        assertEquals("/home", screen)
        go("account")
        assertEquals(null, screen)
        back()
        assertEquals("/home", screen)
    }

    @Test
    fun theDestinationOfANavHostInsideADestinationNamesTheEntry() {
        lateinit var inner: NavHostController
        started({
            Host {
                composable("nested") {
                    inner = rememberNavController()
                    fslScreens(inner)
                    NavHost(inner, startDestination = "list") {
                        composable("list") { BasicText("list") }
                        composable("item") { BasicText("item") }
                    }
                }
            }
        }) {
            go("nested")
            assertEquals("/list", screen)
            onMain { inner.navigate("item") }
            letItSettle()
            assertEquals("/item", screen)
            go("account")
            assertEquals("/account", screen)
            back()
            assertEquals("/item", screen)
            onMain { inner.popBackStack() }
            letItSettle()
            back()
            assertEquals(listOf("/home", "/list", "/item", "/account", "/item", "/list", "/home"), screenSteps())
        }
    }

    private fun backEvent(progress: Float) = BackEventCompat(10f, 500f, progress, BackEventCompat.EDGE_LEFT)
}
