package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlacesTest : FSLTestCase() {
    private fun trailAndScreen(): Pair<List<String>, String?> {
        platform.runMain()
        FSL.sendFeedback("now ${outbox.started}")
        val entry = sent().last()
        return entry.trail to entry.labels["screen"]
    }

    @Test
    fun theScreenBeneathIsInFrontAgainWhenTheOneOnItGoes() {
        configure()
        client.screenAppeared("list", NamedScreen("List"))
        platform.runMain()
        client.screenAppeared("item", NamedScreen("Item"))
        platform.runMain()
        client.screenDisappeared("item")
        assertEquals(listOf("nav:List", "nav:Item", "nav:List") to "List", trailAndScreen())
    }

    @Test
    fun screensThatChangeInOneTurnLeaveOneStep() {
        configure()
        client.screenAppeared("a", NamedScreen("A"))
        client.screenAppeared("b", NamedScreen("B"))
        assertEquals(listOf("nav:B") to "B", trailAndScreen())
    }

    @Test
    fun theInnermostScreenNamesTheEntry() {
        configure()
        client.screenAppeared("child", NamedScreen("Child"), enclosing = listOf("parent"))
        client.screenAppeared("parent", NamedScreen("Parent"))
        assertEquals("Child", trailAndScreen().second)
    }

    @Test
    fun aScreenThatCoversTheOthersStaysInFront() {
        configure()
        client.screenAppeared("lock", NamedScreen("Locked"), coversTheOthers = true)
        platform.runMain()
        client.screenAppeared("list", NamedScreen("List"))
        assertEquals(listOf("nav:Locked") to "Locked", trailAndScreen())
        client.screenDisappeared("lock")
        assertEquals("List", trailAndScreen().second)
    }

    @Test
    fun viewsAreJoinedOutsideInAndAreNoSteps() {
        configure()
        client.viewAppeared("inner", "Attachment", enclosing = listOf("outer"))
        client.viewAppeared("outer", "payment")
        client.viewAppeared("toast", "Toast")
        assertEquals("payment › Attachment › Toast", FSL.currentPlaceLabels()["view"])
        client.viewDisappeared("outer")
        client.viewDisappeared("inner")
        client.viewDisappeared("toast")
        assertNull(FSL.currentPlaceLabels()["view"])
        assertEquals(emptyList<String>(), trailAndScreen().first)
    }

    @Test
    fun thePlaceLabelsAreAllThereWithOrWithoutAValue() {
        client.navigatedTo("Item", "/item/:id", listOf("7"))
        assertEquals(mapOf("screen" to "Item", "route" to "/item/:id", "path" to "/item/7", "view" to null), FSL.currentPlaceLabels())
    }
}
