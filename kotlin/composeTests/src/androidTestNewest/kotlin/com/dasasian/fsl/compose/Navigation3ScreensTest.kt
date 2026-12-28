package com.dasasian.fsl.compose

import androidx.activity.BackEventCompat
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.scene.DialogSceneStrategy
import androidx.navigation3.scene.Scene
import androidx.navigation3.scene.SceneStrategy
import androidx.navigation3.scene.SceneStrategyScope
import com.dasasian.fsl.NavigationLabels
import com.dasasian.fsl.fslScreen
import com.dasasian.fsl.navigation2.fslScreens as fslScreensOfNavigation2
import com.dasasian.fsl.navigation3.fslScreens
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Test

@Serializable data object HomeKey : NavKey
@Serializable data object AccountKey : NavKey
@Serializable data class OrderKey(val id: Int) : NavKey
@Serializable private data object PrivateKey : NavKey
@Serializable data object GateKey : NavKey
@Serializable data class ConfirmKey(val id: Int) : NavKey
@Serializable data object NestedKey : NavKey
data class PlainKey(val id: Int) : NavKey

private const val DIALOG = "dialog"
private const val PANE = "pane"

private class TwoPanes(
    override val entries: List<NavEntry<NavKey>>,
    override val previousEntries: List<NavEntry<NavKey>>,
) : Scene<NavKey> {
    override val key: Any = PANE
    override val content: @Composable () -> Unit = {
        Row(Modifier.fillMaxSize()) { entries.forEach { Box(Modifier.weight(1f)) { it.Content() } } }
    }

    override fun equals(other: Any?): Boolean = other is TwoPanes && other.entries == entries

    override fun hashCode(): Int = entries.hashCode()
}

private class TwoPaneStrategy : SceneStrategy<NavKey> {
    override fun SceneStrategyScope<NavKey>.calculateScene(entries: List<NavEntry<NavKey>>): Scene<NavKey>? =
        if (entries.size >= 2) TwoPanes(entries.takeLast(2), entries.dropLast(1)) else null
}

@OptIn(ExperimentalMaterial3Api::class)
class Navigation3ScreensTest : MarkTestCase() {
    private lateinit var stack: NavBackStack<NavKey>
    private var isMarkedInside by mutableStateOf(false)
    private var isSheetShown by mutableStateOf(false)
    private var keptOfTheOrder = ""

    @Composable
    private fun Display(
        start: NavKey = HomeKey,
        strategy: SceneStrategy<NavKey> = DialogSceneStrategy(),
        adjust: ((NavigationLabels, NavKey) -> NavigationLabels)? = null,
    ) {
        stack = rememberNavBackStack(start)
        NavDisplayOfThisRun(
            stack,
            strategy,
            fslScreens(
                entryProvider {
                    entry<HomeKey> {
                        BasicText("home")
                        if (isSheetShown) {
                            ModalBottomSheet(onDismissRequest = {}) { BasicText("sheet", Modifier.fslScreen("Sheet")) }
                        }
                    }
                    entry<AccountKey> { BasicText("account") }
                    entry<PrivateKey> { BasicText("private") }
                    entry<PlainKey> { BasicText("plain") }
                    entry<OrderKey> { key ->
                        val kept = rememberSaveable { "order ${key.id}" }
                        keptOfTheOrder = kept
                        BasicText("order")
                        if (isMarkedInside) Box(Modifier.size(100.dp).fslScreen("Inner")) { BasicText("inner") }
                    }
                    entry<ConfirmKey>(metadata = DialogSceneStrategy.dialog()) { BasicText("confirm") }
                    entry<GateKey> {
                        LaunchedEffect(Unit) {
                            stack.add(HomeKey)
                            stack.remove(GateKey)
                        }
                    }
                    entry<NestedKey> {
                        val inner = rememberNavController()
                        fslScreensOfNavigation2(inner)
                        NavHost(inner, startDestination = "list") { composable("list") { BasicText("list") } }
                    }
                },
                adjust,
            ),
        )
    }

    private fun started(content: @Composable () -> Unit = { Display() }, test: () -> Unit) {
        launch(content).use {
            letItSettle()
            test()
        }
    }

    private fun change(work: () -> Unit) {
        onMain(work)
        letItSettle()
    }

    private fun go(key: NavKey) = change { stack.add(key) }

    private fun back() = change { stack.removeLastOrNull() }

    @Test
    fun eachKeyShownIsOneStepAlsoWithAnotherId() = started {
        assertEquals(Triple("HomeKey", "/homeKey", "/homeKey"), place())
        go(OrderKey(1))
        assertEquals(Triple("OrderKey", "/orderKey/:id", "/orderKey/1"), place())
        assertEquals("order 1", keptOfTheOrder)
        go(OrderKey(2))
        back()
        assertEquals("/orderKey/1", label("path"))
        assertEquals("order 1", keptOfTheOrder)
        back()
        go(PrivateKey)
        assertEquals(listOf("HomeKey", "OrderKey", "OrderKey", "OrderKey", "HomeKey", "PrivateKey"), screenSteps())
    }

    @Test
    fun keysThatAreTakenOffTogetherAndTabsAreOneStepEach() = started {
        go(OrderKey(1))
        go(AccountKey)
        change {
            stack.removeAll { it != HomeKey }
        }
        val seen = screensFromNow()
        change {
            stack.clear()
            stack.add(AccountKey)
        }
        change {
            stack.clear()
            stack.add(HomeKey)
        }
        assertEquals(listOf("HomeKey", "OrderKey", "AccountKey", "HomeKey", "AccountKey", "HomeKey"), screenSteps())
        assertEquals(false, null in seen())
    }

    @Test
    fun ofARedirectOnlyTheDestinationIsAStep() = started({ Display(start = GateKey) }) {
        assertEquals("HomeKey", screen)
        assertEquals(listOf("HomeKey"), screenSteps())
    }

    @Test
    fun aStackBuiltFromALinkShowsItsLastKeyOnly() = started {
        change {
            stack.clear()
            stack.addAll(listOf(HomeKey, AccountKey, OrderKey(9)))
        }
        assertEquals(listOf("HomeKey", "OrderKey"), screenSteps())
    }

    @Test
    fun aBackGestureThatIsTakenBackAddsNoStep() {
        launch { Display() }.use { scenario ->
            letItSettle()
            go(AccountKey)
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
            assertEquals("AccountKey", screen)
            assertEquals(listOf("HomeKey", "AccountKey"), screenSteps())
            beginTheGesture()
            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            awaitEquals("HomeKey") { screen }
            assertEquals(listOf("HomeKey", "AccountKey", "HomeKey"), screenSteps())
        }
    }

    @Test
    fun anActivityMadeAnewAddsNoStep() {
        launch { Display() }.use { scenario ->
            letItSettle()
            go(OrderKey(1))
            scenario.recreate()
            letItSettle()
            assertEquals("/orderKey/1", label("path"))
            back()
            assertEquals(listOf("HomeKey", "OrderKey", "HomeKey"), screenSteps())
        }
    }

    @Test
    fun aDialogIsAScreenOverTheOneBeneath() = started {
        go(OrderKey(1))
        change { isMarkedInside = true }
        go(ConfirmKey(7))
        assertEquals("/confirmKey/7", label("path"))
        back()
        assertEquals("Inner", screen)
        assertEquals(listOf("HomeKey", "OrderKey", "Inner", "ConfirmKey", "Inner"), screenSteps())
    }

    @Test
    fun aMarkInsideAnEntryNamesTheEntry() = started {
        go(OrderKey(1))
        change { isMarkedInside = true }
        assertEquals("Inner", screen)
        change { isMarkedInside = false }
        assertEquals("/orderKey/1", label("path"))
        change { isMarkedInside = true }
        go(AccountKey)
        assertEquals(listOf("HomeKey", "OrderKey", "Inner", "OrderKey", "Inner", "AccountKey"), screenSteps())
    }

    @Test
    fun aSheetOverAnEntryNamesTheEntry() = started {
        change { isSheetShown = true }
        assertEquals("Sheet", screen)
        change { isSheetShown = false }
        assertEquals(listOf("HomeKey", "Sheet", "HomeKey"), screenSteps())
    }

    @Test
    fun theBackgroundAndTheReturnAddNoStep() = started {
        go(OrderKey(1))
        goHome()
        letItSettle()
        assertEquals("/orderKey/1", label("path"))
        comeBack()
        letItSettle()
        assertEquals(listOf("HomeKey", "OrderKey"), screenSteps())
    }

    @Test
    fun aChangeOfOnePaneAddsNoStepForTheOther() = started({ Display(strategy = TwoPaneStrategy()) }) {
        go(OrderKey(1))
        assertEquals("/orderKey/1", label("path"))
        change { stack[stack.lastIndex] = OrderKey(2) }
        assertEquals("/orderKey/2", label("path"))
        change { stack[stack.lastIndex] = AccountKey }
        back()
        assertEquals(listOf("HomeKey", "OrderKey", "OrderKey", "AccountKey", "HomeKey"), screenSteps())
    }

    @Test
    fun theDestinationOfANavHostInsideAnEntryNamesTheEntry() = started {
        go(NestedKey)
        assertEquals("/list", screen)
        go(AccountKey)
        back()
        back()
        assertEquals(listOf("HomeKey", "/list", "AccountKey", "/list", "HomeKey"), screenSteps())
    }

    @Test
    fun theKeyOfANavDisplayInsideADestinationNamesTheEntry() {
        lateinit var outer: NavHostController
        started({
            outer = rememberNavController()
            fslScreensOfNavigation2(outer)
            NavHost(outer, startDestination = "tabs") {
                composable("tabs") { Display() }
                composable("about") { BasicText("about") }
            }
        }) {
            assertEquals("HomeKey", screen)
            go(AccountKey)
            change { outer.navigate("about") }
            change { outer.popBackStack() }
            assertEquals("AccountKey", screen)
            back()
            assertEquals(listOf("HomeKey", "AccountKey", "/about", "AccountKey", "HomeKey"), screenSteps())
        }
    }

    @Test
    fun aKeyThatIsNotSerializableNamesNothingUnlessAdjustNamesIt() = started {
        go(PlainKey(1))
        assertEquals(null, screen)
        back()
        assertEquals("HomeKey", screen)
    }

    @Test
    fun adjustNamesAKeyAndOneThatThrowsIsPassedOver() = started({
        Display(adjust = { labels, key ->
            when (key) {
                is PlainKey -> NavigationLabels("Plain", "/plain/:id", "/plain/${key.id}")
                is HomeKey -> error("broken")
                else -> labels
            }
        })
    }) {
        assertEquals("HomeKey", screen)
        go(PlainKey(1))
        assertEquals(Triple("Plain", "/plain/:id", "/plain/1"), place())
    }

    private fun backEvent(progress: Float) = BackEventCompat(10f, 500f, progress, BackEventCompat.EDGE_LEFT)
}
