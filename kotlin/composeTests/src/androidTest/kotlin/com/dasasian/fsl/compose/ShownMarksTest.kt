package com.dasasian.fsl.compose

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PageSize
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.platform.AndroidUiDispatcher
import androidx.compose.ui.unit.dp
import com.dasasian.fsl.fslScreen
import com.dasasian.fsl.fslView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalFoundationApi::class)
class ShownMarksTest : MarkTestCase() {
    private fun scroll(work: suspend () -> Unit) {
        val isDone = CountDownLatch(1)
        onMain {
            CoroutineScope(AndroidUiDispatcher.Main).launch {
                work()
                isDone.countDown()
            }
        }
        assertTrue(isDone.await(15, TimeUnit.SECONDS))
        instrumentation.waitForIdleSync()
    }

    private val views: Set<String> get() = label("view")?.split(" › ")?.toSet().orEmpty()

    @Test
    fun aPageOfAPagerThatIsMadeButNotSeenIsNoScreen() {
        lateinit var pager: PagerState
        launch {
            pager = rememberPagerState { 4 }
            HorizontalPager(pager, Modifier, androidx.compose.foundation.layout.PaddingValues(0.dp), PageSize.Fill, 1) {
                Screen("Page$it")
            }
        }.use {
            awaitEquals("Page0") { screen }
            letItSettle()
            assertEquals(listOf("Page0"), screenSteps())
            scroll { pager.animateScrollToPage(1) }
            awaitEquals("Page1") { screen }
            scroll { pager.animateScrollToPage(2) }
            awaitEquals("Page2") { screen }
            scroll { pager.animateScrollToPage(1) }
            awaitEquals("Page1") { screen }
            assertEquals(listOf("Page0", "Page1", "Page2", "Page1"), screenSteps())
        }
    }

    @Test
    fun onlyTheRowsOfALazyListThatCanBeSeenAreViewsAlsoWhenARowIsUsedForOtherData() {
        lateinit var list: LazyListState
        var rows by mutableStateOf((0..60).toList())
        launch {
            list = rememberLazyListState()
            LazyColumn(Modifier.fillMaxWidth().height(200.dp), list) {
                items(rows, key = { it }, contentType = { "row" }) {
                    Box(Modifier.fillMaxWidth().height(100.dp).fslView("row$it")) { BasicText("$it") }
                }
            }
        }.use {
            awaitEquals(setOf("row0", "row1")) { views }
            scroll { list.scrollToItem(20) }
            awaitEquals(setOf("row20", "row21")) { views }
            scroll { list.scrollToItem(40) }
            awaitEquals(setOf("row40", "row41")) { views }
            scroll { list.scrollToItem(0) }
            awaitEquals(setOf("row0", "row1")) { views }
            onMain { rows = listOf(7, 8) }
            awaitEquals(setOf("row7", "row8")) { views }
        }
    }

    @Test
    fun aPinnedRowThatIsScrolledAwayIsNotSeen() {
        lateinit var list: LazyListState
        launch {
            list = rememberLazyListState()
            LazyColumn(Modifier.fillMaxWidth().height(200.dp), list) {
                items(60) { index ->
                    if (index == 0) {
                        val container = LocalPinnableContainer.current
                        DisposableEffect(Unit) {
                            val pinned = container?.pin()
                            onDispose { pinned?.release() }
                        }
                    }
                    Box(Modifier.fillMaxWidth().height(100.dp).fslView("row$index"))
                }
            }
        }.use {
            awaitEquals(setOf("row0", "row1")) { views }
            scroll { list.scrollToItem(30) }
            awaitEquals(setOf("row30", "row31")) { views }
        }
    }

    @Test
    fun aClosedDrawerAMarkOfNoSizeAndOneClippedAwayAreNotSeen() {
        var height by mutableStateOf(100.dp)
        launch {
            Column {
                ModalNavigationDrawer(
                    drawerContent = { ModalDrawerSheet { BasicText("drawer", Modifier.fslView("Drawer")) } },
                    drawerState = rememberDrawerState(DrawerValue.Closed),
                    modifier = Modifier.height(100.dp),
                ) { BasicText("under the drawer") }
                Box(Modifier.fslView("Empty"))
                Box(Modifier.fillMaxWidth().height(height).clipToBounds()) {
                    Box(Modifier.requiredSize(50.dp).fslView("Folded"))
                }
                Box(Modifier.size(10.dp).fslView("Seen"))
            }
        }.use {
            awaitEquals(setOf("Folded", "Seen")) { views }
            letItSettle()
            assertEquals(setOf("Folded", "Seen"), views)
            onMain { height = 0.dp }
            awaitEquals(setOf("Seen")) { views }
            onMain { height = 100.dp }
            awaitEquals(setOf("Folded", "Seen")) { views }
        }
    }

    @Test
    fun aNameARouteOrAnIdThatChangesWhileShownChangesTheLabels() {
        var name by mutableStateOf("Order")
        var id by mutableStateOf("1")
        var view by mutableStateOf("Old")
        launch {
            Box(Modifier.fillMaxSize().fslScreen(name, route = "/orders/:id", ids = listOf(id))) {
                BasicText("x", Modifier.fslView(view))
            }
        }.use {
            awaitEquals("/orders/1") { label("path") }
            onMain { id = "2" }
            awaitEquals("/orders/2") { label("path") }
            onMain { view = "New" }
            awaitEquals("New") { label("view") }
            onMain { name = "Receipt" }
            awaitEquals("Receipt") { screen }
            assertEquals("/orders/:id", label("route"))
            assertEquals(listOf("Order", "Order", "Receipt"), screenSteps())
        }
    }

    @Test
    fun aMarkThatIsPutOnAndTakenOffSomethingAlreadyShownIsSeenAndGone() {
        var isMarked by mutableStateOf(false)
        launch {
            Screen("A") { Box(Modifier.size(50.dp).then(if (isMarked) Modifier.fslView("Added") else Modifier)) }
        }.use {
            awaitEquals("A") { screen }
            letItSettle()
            onMain { isMarked = true }
            awaitEquals("Added") { label("view") }
            onMain { isMarked = false }
            awaitEquals(null) { label("view") }
        }
    }

    @Test
    fun contentThatMovesKeepsOneMarkAndNoStep() {
        var isInARow by mutableStateOf(false)
        val card = movableContentOf {
            Box(Modifier.size(50.dp).fslScreen("Card")) { BasicText("x", Modifier.fslView("Inside")) }
        }
        launch { if (isInARow) Row { card() } else Column { card() } }.use {
            awaitEquals("Card") { screen }
            letItSettle()
            onMain { isInARow = true }
            letItSettle()
            assertEquals("Card", screen)
            assertEquals("Inside", label("view"))
            assertEquals(listOf("Card"), screenSteps())
        }
    }

    @Test
    fun theLabelsOfThePlaceAreThoseOfTheMarksAndFeedbackCanCarryThem() {
        var isOnTheForm by mutableStateOf(false)
        launch {
            if (isOnTheForm) {
                Screen("Feedback")
            } else {
                Box(Modifier.fillMaxSize().fslScreen("Order", "/orders/:id", listOf("7"))) {
                    Box(Modifier.size(50.dp).fslView("payment")) { BasicText("x", Modifier.fslView("Card")) }
                }
            }
        }.use {
            awaitEquals("payment › Card") { label("view") }
            val place = com.dasasian.fsl.FSL.currentPlaceLabels()
            assertEquals(
                mapOf("screen" to "Order", "route" to "/orders/:id", "path" to "/orders/7", "view" to "payment › Card"),
                place,
            )
            onMain { isOnTheForm = true }
            awaitEquals("Feedback") { screen }
            com.dasasian.fsl.FSL.sendFeedback("broken", labels = place)
            assertEquals("Feedback", entryNow().labels["screen"])
        }
    }
}
