package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Test

class RouterPlacesTest : FSLTestCase() {
    private fun steps(): List<String> {
        platform.runMain()
        FSL.sendFeedback("now ${outbox.started}")
        return sent().last().trail
    }

    private val screen: String? get() = FSL.currentPlaceLabels()["screen"]

    private fun routerShows(id: String, name: String = id, enclosing: List<Any> = emptyList(), owner: Any? = null) =
        client.screenAppeared(id, NamedScreen(name), enclosing, isOfRouter = true, owner = owner)

    @Test
    fun theRoutersLastScreenStaysUntilTheNextIsShown() {
        configure()
        routerShows("list", "List")
        platform.runMain()
        client.routerScreenAwaited("item")
        client.screenDisappeared("list")
        platform.runMain()
        assertEquals("List", screen)
        routerShows("item", "Item")
        assertEquals(listOf("nav:List", "nav:Item"), steps())
    }

    @Test
    fun oneThatIsShownAgainUnderTheSameNameIsNoStep() {
        configure()
        routerShows("tab", "Tab")
        platform.runMain()
        client.routerScreenAwaited("tab anew")
        client.screenDisappeared("tab")
        platform.runMain()
        routerShows("tab anew", "Tab")
        assertEquals(listOf("nav:Tab"), steps())
    }

    @Test
    fun whenNothingIsAwaitedItGoesWithTheTurn() {
        configure()
        client.screenAppeared("beneath", NamedScreen("Beneath"))
        platform.runMain()
        routerShows("item", "Item")
        platform.runMain()
        client.screenDisappeared("item")
        assertEquals(listOf("nav:Beneath", "nav:Item", "nav:Beneath"), steps())
    }

    @Test
    fun itGoesWhenWhatWasAwaitedIsNoLonger() {
        configure()
        client.screenAppeared("beneath", NamedScreen("Beneath"))
        routerShows("item", "Item")
        platform.runMain()
        client.routerScreenAwaited("other")
        client.screenDisappeared("item")
        platform.runMain()
        assertEquals("Item", screen)
        client.routerScreenNoLongerAwaited("other")
        platform.runMain()
        assertEquals("Beneath", screen)
    }

    @Test
    fun aMarkInsideARoutersScreenStaysAsLongAsTheScreenDoes() {
        configure()
        routerShows("list", "List")
        client.screenAppeared("sheet", NamedScreen("Sheet"), enclosing = listOf("list"))
        platform.runMain()
        client.routerScreenAwaited("item")
        client.screenDisappeared("sheet")
        client.screenDisappeared("list")
        platform.runMain()
        routerShows("item", "Item")
        assertEquals(listOf("nav:Sheet", "nav:Item"), steps())
    }

    @Test
    fun aRouterInsideAScreenOfAnotherNamesTheEntry() {
        configure()
        routerShows("inner", "Inner", enclosing = listOf("outer owner"))
        routerShows("outer mark", "Outer", owner = "outer owner")
        assertEquals("Inner", screen)
    }

    @Test
    fun aMarkThatKnowsOnlyItsOwnerIsInsideTheRoutersScreen() {
        configure()
        client.screenAppeared("sheet", NamedScreen("Sheet"), enclosing = listOf("entry"))
        routerShows("entry", "Entry")
        assertEquals("Sheet", screen)
    }
}
