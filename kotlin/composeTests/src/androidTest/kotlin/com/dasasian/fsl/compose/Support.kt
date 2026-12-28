package com.dasasian.fsl.compose

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.Choreographer
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL
import com.dasasian.fsl.LogPayload
import com.dasasian.fsl.fslScreen
import com.dasasian.fsl.testing.Capture
import com.dasasian.fsl.testing.captureEntries
import com.dasasian.fsl.testing.resetSession
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before

private const val WAIT_AT_MOST_MILLIS = 15_000L
private const val LONGER_THAN_A_TRANSITION_MILLIS = 1500L

open class FirstActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { content() }
    }

    companion object {
        var content: @Composable () -> Unit = {}
    }
}

class SecondActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { content() }
    }

    companion object {
        var content: @Composable () -> Unit = {}
    }
}

class SeeThroughActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { BasicText("see-through", Modifier.fslScreen("SeeThrough")) }
    }
}

@Composable
fun Screen(name: String, content: @Composable () -> Unit = {}) {
    Box(Modifier.fillMaxSize().fslScreen(name)) {
        BasicText(name)
        content()
    }
}

/** An app's test of its marks: only what an app can call. */
abstract class MarkTestCase {
    protected val instrumentation = InstrumentationRegistry.getInstrumentation()
    protected val context: Context = instrumentation.targetContext
    private lateinit var capture: Capture

    @Before
    fun startFromNothing() {
        capture = captureEntries()
        FSL.configure(context, "example-app", "1.0.0", Consent.GRANTED, logFunction = capture.logFunction)
        resetSession()
    }

    @After
    fun leaveNothing() {
        FirstActivity.content = {}
        SecondActivity.content = {}
    }

    protected fun launch(content: @Composable () -> Unit): ActivityScenario<FirstActivity> {
        FirstActivity.content = content
        return ActivityScenario.launch(FirstActivity::class.java)
    }

    protected fun onMain(work: () -> Unit) = instrumentation.runOnMainSync(work)

    protected fun letItSettle(millis: Long = LONGER_THAN_A_TRANSITION_MILLIS) {
        instrumentation.waitForIdleSync()
        Thread.sleep(millis)
        instrumentation.waitForIdleSync()
    }

    protected fun label(name: String): String? = FSL.currentPlaceLabels()[name]

    protected val screen: String? get() = label("screen")

    protected fun <T> awaitEquals(expected: T, actual: () -> T) {
        val deadline = System.currentTimeMillis() + WAIT_AT_MOST_MILLIS
        while (actual() != expected && System.currentTimeMillis() < deadline) Thread.sleep(50)
        assertEquals(expected, actual())
    }

    /** The `screen` label at each frame from now on. */
    protected fun screensFromNow(): () -> List<String?> {
        val seen = mutableListOf<String?>()
        var isWanted = true
        onMain {
            val eachFrame = object : Choreographer.FrameCallback {
                override fun doFrame(frameTimeNanos: Long) {
                    if (!isWanted) return
                    seen += screen
                    Choreographer.getInstance().postFrameCallback(this)
                }
            }
            Choreographer.getInstance().postFrameCallback(eachFrame)
        }
        return {
            onMain { isWanted = false }
            seen.distinct()
        }
    }

    protected fun place(): Triple<String?, String?, String?> = Triple(screen, label("route"), label("path"))

    protected fun entryNow(): LogPayload {
        FSL.sendFeedback("now")
        runBlocking { withTimeout(20.seconds) { capture.settled() } }
        return capture.entries.last()
    }

    protected fun steps(): List<String> = entryNow().breadcrumbs.orEmpty().map { it.name }

    /** What is added to the trail from now on: the test before can leave a state step behind. */
    protected fun stepsFromNow(): () -> List<String> {
        val before = steps().size
        return { steps().drop(before) }
    }

    protected fun screenSteps(): List<String> =
        entryNow().breadcrumbs.orEmpty().filter { it.type == LogPayload.Breadcrumb.Kind.NAV }.map { it.name }

    protected fun goHome() {
        assertTrue(
            "Android did not take the Home action",
            instrumentation.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME),
        )
        awaitEquals("app_background") { steps().lastOrNull() }
    }

    protected fun comeBack() {
        context.startActivity(
            Intent(context, FirstActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
        )
        awaitEquals("app_foreground") { steps().lastOrNull() }
    }
}
