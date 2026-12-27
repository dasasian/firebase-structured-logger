package com.dasasian.fsl.compose

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.content.pm.ActivityInfo
import android.os.Bundle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.window.Dialog
import androidx.compose.foundation.text.BasicText
import com.dasasian.fsl.fslScreen
import com.dasasian.fsl.fslView
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.assertEquals
import org.junit.Test

class ActivityMarksTest : MarkTestCase() {
    private var second: Activity? = null

    private val watch = object : Application.ActivityLifecycleCallbacks {
        val screensAtResume = CopyOnWriteArrayList<String?>()

        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
            if (activity is SecondActivity || activity is SeeThroughActivity) second = activity
        }

        override fun onActivityResumed(activity: Activity) {
            if (activity is FirstActivity) screensAtResume += screen
        }

        override fun onActivityStarted(activity: Activity) {}
        override fun onActivityPaused(activity: Activity) {}
        override fun onActivityStopped(activity: Activity) {}
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
        override fun onActivityDestroyed(activity: Activity) {}
    }

    private val application get() = context.applicationContext as Application

    private fun open(activity: Class<out Activity>) =
        context.startActivity(Intent(context, activity).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

    private fun finishTheSecond() = onMain { second!!.finish() }

    private fun watching(work: () -> Unit) {
        application.registerActivityLifecycleCallbacks(watch)
        try {
            work()
        } finally {
            application.unregisterActivityLifecycleCallbacks(watch)
        }
    }

    @Test
    fun anActivityOverAnotherIsInFrontAndTheFirstAgainByTheTimeItIsResumed() = watching {
        SecondActivity.content = { Screen("B") }
        launch { Screen("A") }.use {
            awaitEquals("A") { screen }
            open(SecondActivity::class.java)
            awaitEquals("B") { screen }
            letItSettle()
            watch.screensAtResume.clear()
            finishTheSecond()
            awaitEquals("A") { screen }
            letItSettle()
            assertEquals(listOf("A"), watch.screensAtResume.toList())
            assertEquals(listOf("A", "B", "A"), screenSteps())
        }
    }

    @Test
    fun theFirstActivityBroughtToTheFrontAgainIsInFrontWhileTheOtherStillLives() {
        SecondActivity.content = { Screen("B") }
        launch { Screen("A") }.use {
            awaitEquals("A") { screen }
            open(SecondActivity::class.java)
            awaitEquals("B") { screen }
            letItSettle()
            context.startActivity(
                Intent(context, FirstActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            )
            awaitEquals("A") { screen }
        }
    }

    @Test
    fun anActivityWithNoMarkHidesTheScreenBeneathUntilItGoes() = watching {
        SecondActivity.content = { BasicText("unmarked") }
        launch { Screen("A") }.use {
            awaitEquals("A") { screen }
            open(SecondActivity::class.java)
            awaitEquals(null) { screen }
            finishTheSecond()
            awaitEquals("A") { screen }
            assertEquals(listOf("A", "A"), screenSteps())
        }
    }

    @Test
    fun theAppGoesToTheBackgroundAndBackWithItsMarksAndNoNewStep() {
        launch { Screen("A") { BasicText("card", Modifier.fslView("Card")) } }.use {
            awaitEquals("Card") { label("view") }
            val added = stepsFromNow()
            goHome()
            assertEquals("A", screen)
            assertEquals("Card", label("view"))
            comeBack()
            letItSettle()
            assertEquals(listOf("app_background", "app_foreground"), added())
        }
    }

    @Test
    fun aSeeThroughActivityStaysInFrontThroughTheBackgroundWithNoNewStep() = watching {
        launch { Screen("A") }.use {
            awaitEquals("A") { screen }
            open(SeeThroughActivity::class.java)
            awaitEquals("SeeThrough") { screen }
            goHome()
            comeBack()
            letItSettle()
            assertEquals("SeeThrough", screen)
            assertEquals(listOf("A", "SeeThrough"), screenSteps())
            finishTheSecond()
            awaitEquals("A") { screen }
        }
    }

    @Test
    fun aScreenThatComesUpUnderASeeThroughActivityIsNotInFrontUntilThatOneGoes() = watching {
        var isLoaded by mutableStateOf(false)
        launch { if (isLoaded) Screen("Loaded") else Screen("A") }.use {
            awaitEquals("A") { screen }
            open(SeeThroughActivity::class.java)
            awaitEquals("SeeThrough") { screen }
            onMain { isLoaded = true }
            letItSettle()
            assertEquals("SeeThrough", screen)
            finishTheSecond()
            awaitEquals("Loaded") { screen }
        }
    }

    @Test
    fun anActivityMadeAnewWithTheSameScreenAddsNoStepAndNoViewTwice() {
        val labels = CopyOnWriteArrayList<String?>()
        launch {
            Screen("A") {
                BasicText("card", Modifier.fslView("Card"))
                androidx.compose.runtime.LaunchedEffect(Unit) { labels += label("view") }
            }
        }.use { scenario ->
            awaitEquals("Card") { label("view") }
            scenario.recreate()
            letItSettle()
            scenario.onActivity { it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            letItSettle(3000)
            assertEquals(listOf("A"), screenSteps())
            assertEquals("Card", label("view"))
            assertEquals(emptyList<String?>(), labels.filter { it != null && it != "Card" })
        }
    }

    @Test
    fun aDialogThatIsOpenWhileTheActivityIsMadeAnewAddsNoStep() {
        launch {
            val isOpen by rememberSaveable { mutableStateOf(true) }
            Screen("A") {
                if (isOpen) Dialog(onDismissRequest = {}) { BasicText("dialog", Modifier.fslScreen("Dialog")) }
            }
        }.use { scenario ->
            awaitEquals("Dialog") { screen }
            letItSettle()
            val before = screenSteps()
            scenario.recreate()
            letItSettle(3000)
            assertEquals("Dialog", screen)
            assertEquals(before, screenSteps())
        }
    }

    @Test
    fun aMarkThatTheNewConfigurationDoesNotShowIsGone() {
        launch {
            val isWide = LocalConfiguration.current.screenWidthDp > LocalConfiguration.current.screenHeightDp
            Screen("A") { if (!isWide) BasicText("tall only", Modifier.fslView("Tall")) }
        }.use { scenario ->
            awaitEquals("Tall") { label("view") }
            scenario.onActivity { it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            awaitEquals(null) { label("view") }
            assertEquals("A", screen)
            assertEquals(listOf("A"), screenSteps())
        }
    }
}
