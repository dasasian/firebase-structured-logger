package com.dasasian.fsl.live

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.navigation3.runtime.NavKey
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL
import com.dasasian.fsl.LogSeverity
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private const val ATTEMPTS_PER_PATH = 4
private const val SENT_IN_FRONT = 7
private const val SUMMARIES = 2
private const val ORDER = 42
private val TIME_ALLOWED = 90.seconds

internal sealed class CheckoutError(message: String) : Exception(message) {
    class Declined : CheckoutError("the card was declined")

    class OutOfStock : CheckoutError("nothing is left")

    class Unhandled : CheckoutError("nothing caught this")
}

/** Android makes an activity anew when it likes, as when the phone finds its network. The visit is made once. */
internal class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val settings = Settings(intent)
        setContent { ScreensOfTheVisit(settings.router) }
        if (hasStarted) return
        hasStarted = true
        LiveRun(applicationContext, settings).start()
    }

    private companion object {
        var hasStarted = false
    }
}

/**
 * One run of the live test: the same visits as the web's `realClient.ts` and the iOS program. Its
 * outcome is one line in logcat, which `typescript/smoke/androidClient.ts` reads.
 */
private class LiveRun(private val context: Context, private val settings: Settings) {
    private val sends = Sends(settings)
    private var isCrashingOnPurpose = false

    fun start() {
        FSL.configure(
            context = context,
            appId = settings.appId,
            releaseId = settings.releaseId,
            consent = Consent.GRANTED,
            minSeverity = LogSeverity.DEBUG,
            logFunction = sends.logFunction,
        )
        FSL.setUser("smoke-user", labels = mapOf("smokeRunId" to settings.runId))
        sayTheOutcomeOfAVisitThatCrashed()
        FSL.enableCrashReports()
        CoroutineScope(Dispatchers.Main).launch {
            val sent = if (settings.isRestart) sendWhatWaited() else visitAndLeave()
            when {
                !sent || sends.failed > 0 -> say("failed: ${sends.delivered} sent, ${sends.failed} not")
                settings.isRestart -> say("sent")
                else -> crash()
            }
        }
    }

    private fun crash() {
        isCrashingOnPurpose = true
        Handler(Looper.getMainLooper()).post { payTheLastOrder() }
    }

    private fun payTheLastOrder() {
        takeTheLastCard()
    }

    private fun takeTheLastCard() {
        throw CheckoutError.Unhandled()
    }

    private fun sayTheOutcomeOfAVisitThatCrashed() {
        val before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            if (isCrashingOnPurpose) say("sent")
            before?.uncaughtException(thread, error)
        }
    }

    private fun say(outcome: String) {
        Log.i("FSLLive", "${settings.runId} ${if (settings.isRestart) "restart" else "visit"} $outcome")
    }

    private suspend fun sendWhatWaited(): Boolean = isSoInTime { sends.delivered == 2 }

    private suspend fun visitAndLeave(): Boolean {
        for (firstAction in listOf("apply_discount", "edit_quantity")) {
            repeat(ATTEMPTS_PER_PATH) { attempt -> arriveAtCheckout(firstAction, attempt) }
        }
        FSL.sendFeedback(
            settings.feedbackText,
            attachments = mapOf(settings.fileName to settings.feedbackText.encodeToByteArray()),
        )
        FSL.warning(settings.lateMessage, labels = mapOf("smokeWrittenAt" to System.currentTimeMillis().toString()))
        val areFirstAttemptsOver = isSoInTime { sends.delivered == SENT_IN_FRONT && sends.wasTheLateEntryHeldBack }
        leaveForTheHomeScreen()
        return areFirstAttemptsOver && isSoInTime { sends.delivered == SENT_IN_FRONT + SUMMARIES }
    }

    /**
     * Every attempt starts by arriving at the screen, as a user's does: only the actions since the
     * last screen tell one repeat from another.
     */
    private suspend fun arriveAtCheckout(firstAction: String, attempt: Int) {
        show(Cart, "Cart")
        show(Checkout(ORDER), "Checkout")
        FSL.bc.action(firstAction)
        FSL.bc.action("tap_place_order")
        try {
            pay(cardsLeft = attempt)
        } catch (declined: CheckoutError) {
            FSL.error(settings.errorMessage, declined)
        }
    }

    private suspend fun show(screen: NavKey, named: String) {
        screenOfTheVisit.value = screen
        check(isSoInTime { FSL.currentPlaceLabels()["screen"] == named }) { "the screen $named was not shown" }
    }

    private fun leaveForTheHomeScreen() = context.startActivity(
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )

    private fun pay(cardsLeft: Int): Nothing =
        throw if (cardsLeft >= 0) CheckoutError.Declined() else CheckoutError.OutOfStock()

    private suspend fun isSoInTime(isSo: () -> Boolean): Boolean = withTimeoutOrNull(TIME_ALLOWED) {
        while (!isSo()) delay(100.milliseconds)
        true
    } ?: false
}
