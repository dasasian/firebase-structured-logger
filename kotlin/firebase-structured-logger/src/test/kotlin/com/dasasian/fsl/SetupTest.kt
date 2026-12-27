package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SetupTest : FSLTestCase() {
    @Test
    fun beforeConfigureAStepIsKeptAndAnEntryIsDropped() {
        FSL.bc.action("open-app")
        FSL.error("too early")
        configure()
        FSL.warning("set up")
        assertEquals(listOf("set up"), sent().map { it.message })
        assertEquals(listOf("action:open-app"), sent().single().trail)
    }

    @Test
    fun aSecondConfigureReplacesTheFirstAndForgetsThePersonAndTheAppsLabels() {
        configure()
        FSL.setUser("u1", mapOf("plan" to "pro"))
        FSL.setLabels(mapOf("store" to "main-street"))
        FSL.bc.action("before")
        configure(releaseId = "2.0.0")
        FSL.warning("after")
        val entry = sent().single()
        assertEquals("2.0.0", entry.labels["releaseId"])
        assertNull(entry.labels["userId"])
        assertNull(entry.labels["plan"])
        assertNull(entry.labels["store"])
        assertEquals(listOf("action:before"), entry.trail)
        assertEquals(1, platform.signalsStarted)
    }

    @Test
    fun theFloorIsWarningInAnAppThatCannotBeDebugged() {
        configure()
        FSL.info("an info")
        FSL.debug("a debug")
        FSL.warning("a warning")
        assertEquals(listOf("a warning"), sent().map { it.message })
    }

    @Test
    fun theFloorIsDebugInAnAppThatCanBeDebugged() {
        startNewClient(isDebuggable = true)
        configure()
        FSL.info("an info")
        FSL.debug("a debug")
        assertEquals(listOf("an info", "a debug"), sent().map { it.message })
    }

    @Test
    fun theTestLogIsThreeEntries() {
        configure(minSeverity = LogSeverity.DEBUG)
        FSL.sendTestLog()
        assertEquals(listOf("ERROR", "WARNING", "INFO"), sent().map { it.severity.name })
        assertTrue(sent().all { it.labels["errorType"] == "fsl-verify" })
    }

    @Test
    fun everyEntryHasTheLabelsOfThePhoneAndAnIdOfItsOwn() {
        configure()
        FSL.warning("one")
        FSL.warning("two")
        val (one, two) = sent()
        assertEquals("android", one.labels["platform"])
        assertEquals("Test phone", one.labels["deviceModel"])
        assertEquals("12", one.labels["osVersion"])
        assertNotEquals(one.labels["clientEntryId"], two.labels["clientEntryId"])
    }

    @Test
    fun labelsWinInTheWebsOrderAndOneWithNoValueReplacesAndIsNotSent() {
        configure()
        client.navigatedTo("Checkout")
        FSL.setLabels(mapOf("store" to "app", "plan" to "app", "till" to "app"))
        FSL.setUser("u1", mapOf("plan" to "user", "till" to "user"))
        FSL.warning("a warning", labels = mapOf("till" to "call", "screen" to null, "userId" to null))
        val labels = sent().single().labels
        assertEquals("app", labels["store"])
        assertEquals("user", labels["plan"])
        assertEquals("call", labels["till"])
        assertNull(labels["screen"])
        assertNull(labels["userId"])
    }
}
