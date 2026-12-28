package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Test

class TrailTest : FSLTestCase() {
    private fun trailNow(): List<String> {
        FSL.sendFeedback("trail ${outbox.started}")
        return sent().last().trail
    }

    @Test
    fun stepsSaidFromCode() {
        configure()
        FSL.bc.action("refresh")
        FSL.bc.state("cart_emptied")
        FSL.bc.handledError(SaveError("disk"))
        assertEquals(listOf("action:refresh", "state:cart_emptied", "error:SaveError"), trailNow())
    }

    @Test
    fun fiftyStepsAreKeptAndAStepOfFiveMinutesIsGone() {
        configure()
        for (number in 1..60) FSL.bc.action("$number")
        assertEquals("action:11", trailNow().first())
        assertEquals(50, trailNow().size)
        clock.advance(300.0)
        assertEquals(emptyList<String>(), trailNow())
    }

    @Test
    fun onlyAChangeOfConnectionOrBackgroundIsAStep() {
        client.connectionStartsAs(true)
        configure()
        client.connectionChanged(isOnline = true)
        client.enteredForeground()
        client.appStartsInFront()
        client.enteredForeground()
        client.connectionChanged(isOnline = false)
        client.connectionChanged(isOnline = false)
        client.enteredBackground()
        client.enteredBackground()
        assertEquals(listOf("state:app_foreground", "state:connection_lost", "state:app_background"), trailNow())
    }

    @Test
    fun aResetKeepsWhatIsTrueOfTheDevice() {
        client.connectionStartsAs(true)
        configure()
        client.enteredBackground()
        client.enteredForeground()
        client.resetSession()
        client.connectionChanged(isOnline = true)
        client.enteredForeground()
        assertEquals(emptyList<String>(), trailNow())
    }

    @Test
    fun twoMemoryWarningsInARowAreOneStep() {
        configure()
        client.memoryRanShort()
        client.memoryRanShort()
        FSL.bc.action("tap")
        client.memoryRanShort()
        assertEquals(listOf("state:memory_warning", "action:tap", "state:memory_warning"), trailNow())
    }

    @Test
    fun clearUserEmptiesTheTrail() {
        configure()
        FSL.setUser("u1")
        FSL.bc.action("tap")
        FSL.clearUser()
        assertEquals(emptyList<String>(), trailNow())
    }
}
