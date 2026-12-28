package com.dasasian.fsl.guide.examples.testing

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL
import com.dasasian.fsl.testing.captureEntries
import com.dasasian.fsl.testing.resetSession
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [36])
class PaymentLoggingTest {
    private class CardDeclined : Exception()

    @Test
    fun aFailedPaymentIsLoggedWithTheStepBeforeIt() = runBlocking {
        val capture = captureEntries()
        val context = ApplicationProvider.getApplicationContext<Application>()
        FSL.configure(context, "test", "test", Consent.GRANTED, logFunction = capture.logFunction)
        resetSession()

        FSL.bc.action("tap_pay")
        FSL.error("payment failed", CardDeclined())
        capture.settled()

        val entry = capture.entries.last { it.message == "payment failed" }
        assertEquals("PaymentLoggingTest.CardDeclined", entry.error?.name)
        assertEquals("tap_pay", entry.breadcrumbs?.last()?.name)
    }
}
