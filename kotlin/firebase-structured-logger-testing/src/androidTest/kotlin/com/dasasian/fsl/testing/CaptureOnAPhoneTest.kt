package com.dasasian.fsl.testing

import androidx.test.platform.app.InstrumentationRegistry
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureOnAPhoneTest {
    @Test
    fun aCaptureSeesWhatIsSentAndResetSessionEmptiesTheTrail() = runBlocking {
        val capture = captureEntries()
        FSL.configure(
            InstrumentationRegistry.getInstrumentation().targetContext, "example-app", "1.0.0", Consent.GRANTED,
            logFunction = capture.logFunction,
        )
        resetSession()
        FSL.bc.action("tap")
        FSL.warning("with a step")
        capture.settled()
        assertEquals(listOf("tap"), capture.entries.single().breadcrumbs?.map { it.name })

        capture.clear()
        resetSession()
        FSL.warning("after a reset")
        capture.settled()
        assertEquals(listOf("after a reset"), capture.entries.map { it.message })
        assertEquals(emptyList<String>(), capture.entries.single().breadcrumbs?.map { it.name })
    }
}
