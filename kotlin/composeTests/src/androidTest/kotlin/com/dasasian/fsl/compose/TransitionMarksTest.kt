package com.dasasian.fsl.compose

import androidx.activity.BackEventCompat
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import org.junit.Assert.assertEquals
import org.junit.Test

private const val A_SLOW_TRANSITION_MILLIS = 2000

class TransitionMarksTest : MarkTestCase() {
    private var shown by mutableStateOf("one")

    private fun changesOnceAndIsNamedByTheNewScreenWhileBothAreThere() {
        awaitEquals("one") { screen }
        letItSettle()
        onMain { shown = "two" }
        Thread.sleep(500)
        assertEquals("two", screen)
        letItSettle(3000)
        assertEquals("two", screen)
        assertEquals(listOf("one", "two"), screenSteps())
    }

    @Test
    fun anAnimatedContentLeavesOneStep() {
        launch {
            AnimatedContent(
                shown,
                transitionSpec = {
                    fadeIn(tween(A_SLOW_TRANSITION_MILLIS)) togetherWith fadeOut(tween(A_SLOW_TRANSITION_MILLIS))
                },
                label = "shown",
            ) { Screen(it) }
        }.use { changesOnceAndIsNamedByTheNewScreenWhileBothAreThere() }
    }

    @Test
    fun aCrossfadeLeavesOneStep() {
        launch { Crossfade(shown, animationSpec = tween(A_SLOW_TRANSITION_MILLIS), label = "shown") { Screen(it) } }
            .use { changesOnceAndIsNamedByTheNewScreenWhileBothAreThere() }
    }

    @Test
    fun aBackGestureThatIsTakenBackInNavigationAddsNoStep() {
        lateinit var navigation: NavHostController
        var composedOfHome = 0
        launch {
            navigation = rememberNavController()
            NavHost(navigation, startDestination = "home") {
                composable("home") {
                    DisposableEffect(Unit) {
                        composedOfHome += 1
                        onDispose {}
                    }
                    Screen("home")
                }
                composable("detail") { Screen("detail") }
            }
        }.use { scenario ->
            awaitEquals("home") { screen }
            onMain { navigation.navigate("detail") }
            awaitEquals("detail") { screen }
            letItSettle()
            fun beginTheGesture() {
                scenario.onActivity { it.onBackPressedDispatcher.dispatchOnBackStarted(backEvent(0f)) }
                for (part in 1..5) {
                    scenario.onActivity { it.onBackPressedDispatcher.dispatchOnBackProgressed(backEvent(part / 10f)) }
                    letItSettle(100)
                }
            }
            beginTheGesture()
            letItSettle()
            assertEquals("detail", screen)
            val timesHomeWasComposed = composedOfHome
            scenario.onActivity { it.onBackPressedDispatcher.dispatchOnBackCancelled() }
            letItSettle()
            assertEquals("detail", screen)
            assertEquals(listOf("home", "detail"), screenSteps())
            assertEquals(if (PREVIEWS_THE_SCREEN_BENEATH) 2 else 1, timesHomeWasComposed)
            beginTheGesture()
            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            awaitEquals("home") { screen }
            assertEquals(listOf("home", "detail", "home"), screenSteps())
        }
    }

    @Test
    fun aDestinationOfNavigationIsTheScreenOnceTheTransitionToItHasEnded() {
        lateinit var navigation: NavHostController
        launch {
            navigation = rememberNavController()
            NavHost(
                navigation,
                startDestination = "home",
                enterTransition = { fadeIn(tween(A_SLOW_TRANSITION_MILLIS)) },
                exitTransition = { fadeOut(tween(A_SLOW_TRANSITION_MILLIS)) },
            ) {
                composable("home") { Screen("home") }
                composable("detail") { Screen("detail") }
            }
        }.use {
            awaitEquals("home") { screen }
            letItSettle(3000)
            onMain { navigation.navigate("detail") }
            Thread.sleep(500)
            assertEquals("home", screen)
            awaitEquals("detail") { screen }
            assertEquals(listOf("home", "detail"), screenSteps())
        }
    }

    private fun backEvent(progress: Float) = BackEventCompat(10f, 500f, progress, BackEventCompat.EDGE_LEFT)
}
