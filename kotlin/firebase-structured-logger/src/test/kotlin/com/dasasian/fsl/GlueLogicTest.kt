package com.dasasian.fsl

import com.dasasian.fsl.android.Visibility
import com.dasasian.fsl.android.isMemoryShort
import org.junit.Assert.assertEquals
import org.junit.Test

class GlueLogicTest {
    private val seen = mutableListOf<String>()
    private val windows = mutableListOf<String>()
    private val visibility = Visibility(
        { seen += "back" },
        { seen += "gone" },
        { windows += "covered $it" },
        { windows += "shown again $it" },
    )

    @Test
    fun theLaunchIsNoComingBackAndMovingBetweenActivitiesIsNothing() {
        visibility.started("first")
        visibility.started("second")
        visibility.stopped("first", isChangingConfigurations = false)
        assertEquals(emptyList<String>(), seen)
        visibility.stopped("second", isChangingConfigurations = false)
        visibility.started("second")
        assertEquals(listOf("gone", "back"), seen)
    }

    @Test
    fun anActivityMadeAnewForANewConfigurationNeverLeft() {
        visibility.started("portrait")
        visibility.stopped("portrait", isChangingConfigurations = true)
        visibility.started("landscape")
        assertEquals(emptyList<String>(), seen)
    }

    @Test
    fun anActivityThatStartedBeforeFslDidIsStillHeardLeaving() {
        visibility.stopped("earlier", isChangingConfigurations = false)
        visibility.started("earlier")
        assertEquals(listOf("gone", "back"), seen)
    }

    private fun start(activity: String) {
        visibility.started(activity)
        visibility.resumed(activity)
    }

    @Test
    fun anActivityIsCoveredByOneThatIsResumedOverItAndShownAgainWhenItStarts() {
        start("list")
        visibility.paused("list")
        start("item")
        visibility.stopped("list", isChangingConfigurations = false)
        visibility.paused("item")
        start("list")
        visibility.stopped("item", isChangingConfigurations = false)
        visibility.destroyed("item")
        assertEquals(listOf("covered list", "shown again list", "covered item"), windows)
    }

    @Test
    fun anAppThatGoesToTheBackgroundCoversNoActivity() {
        start("list")
        visibility.paused("list")
        start("dialog-like")
        visibility.paused("dialog-like")
        visibility.stopped("list", isChangingConfigurations = false)
        visibility.stopped("dialog-like", isChangingConfigurations = false)
        assertEquals(emptyList<String>(), windows)
        assertEquals(listOf("gone"), seen)
    }

    @Test
    fun goingOutOfSightAloneIsNoShortMemory() {
        val levels = listOf(5, 10, 15, 20, 40, 60, 80)
        assertEquals(listOf(10, 15, 80), levels.filter(::isMemoryShort))
    }
}
