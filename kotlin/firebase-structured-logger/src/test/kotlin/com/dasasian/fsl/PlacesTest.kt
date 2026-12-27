package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    @Test
    fun aMarkShownAgainTakesThePlaceOfTheOneThatIsLeavingWithNoStep() {
        configure()
        client.screenAppeared("list", NamedScreen("List"))
        platform.runMain()
        client.screenAppeared("item", NamedScreen("Item"))
        client.viewAppeared("card", "Card")
        platform.runMain()
        client.markIsLeaving("item")
        client.markIsLeaving("card")
        client.markIsLeaving("list")
        assertTrue(client.hasLeavingMarks)
        assertEquals(listOf("nav:List", "nav:Item") to "Item", trailAndScreen())
        client.screenAppeared("item anew", NamedScreen("Item"))
        client.screenAppeared("list anew", NamedScreen("List"))
        client.viewAppeared("card anew", "Card")
        assertEquals("Card", FSL.currentPlaceLabels()["view"])
        assertFalse(client.hasLeavingMarks)
        assertEquals(listOf("nav:List", "nav:Item") to "Item", trailAndScreen())
    }

    @Test
    fun aLeavingMarkThatIsNotShownAgainIsForgotten() {
        configure()
        client.screenAppeared("list", NamedScreen("List"))
        platform.runMain()
        client.screenAppeared("detail", NamedScreen("Detail"))
        client.viewAppeared("card", "Card")
        platform.runMain()
        client.markIsLeaving("detail")
        client.markIsLeaving("card")
        client.forgetLeavingMarks()
        assertNull(FSL.currentPlaceLabels()["view"])
        assertEquals(listOf("nav:List", "nav:Detail", "nav:List") to "List", trailAndScreen())
    }

    @Test
    fun theMarksOfACoveredWindowDoNotCountAndAreShownAgainWithItInTheirOwnOrder() {
        configure()
        client.screenAppeared("first", NamedScreen("First"), window = "A")
        client.screenAppeared("second", NamedScreen("Second"), window = "A")
        client.viewAppeared("card", "Card", window = "A")
        platform.runMain()
        client.screenAppeared("other", NamedScreen("Other"), window = "B")
        platform.runMain()
        client.windowCovered("A")
        assertNull(FSL.currentPlaceLabels()["view"])
        client.windowShownAgain("A")
        assertEquals("Card", FSL.currentPlaceLabels()["view"])
        assertEquals(listOf("nav:Second", "nav:Other", "nav:Second") to "Second", trailAndScreen())
    }

    @Test
    fun aCoveredWindowThatIsMadeAnewLeavesNothingBehind() {
        configure()
        client.screenAppeared("under", NamedScreen("Under"), window = "A")
        client.windowCovered("A")
        client.markIsLeaving("under")
        assertFalse(client.hasLeavingMarks)
        assertNull(FSL.currentPlaceLabels()["screen"])
    }

    @Test
    fun aViewThatIsRenamedKeepsItsPlace() {
        client.viewAppeared("a", "Old")
        client.viewAppeared("b", "Toast")
        client.viewChanged("a", "New")
        assertEquals("New › Toast", FSL.currentPlaceLabels()["view"])
    }
}
