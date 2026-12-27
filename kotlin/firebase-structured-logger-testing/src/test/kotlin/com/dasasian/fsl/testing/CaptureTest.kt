package com.dasasian.fsl.testing

import com.dasasian.fsl.FSL
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureTest {
    @Test
    fun anAppsUnitTestCanCallFslWithNoPhoneAndSeesNothingBeforeConfigure() = runBlocking {
        val capture = captureEntries()
        resetSession()
        FSL.bc.action("tap")
        FSL.warning("before configure, dropped")
        capture.settled()
        assertEquals(0, capture.entries.size)
    }
}
