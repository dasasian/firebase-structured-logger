package com.dasasian.fsl

import com.dasasian.fsl.android.Visibility
import com.dasasian.fsl.android.isMemoryShort
import org.junit.Assert.assertEquals
import org.junit.Test

class GlueLogicTest {
    private val seen = mutableListOf<String>()
    private val visibility = Visibility({ seen += "back" }, { seen += "gone" })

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

    @Test
    fun goingOutOfSightAloneIsNoShortMemory() {
        val levels = listOf(5, 10, 15, 20, 40, 60, 80)
        assertEquals(listOf(10, 15, 80), levels.filter(::isMemoryShort))
    }
}
