package com.dasasian.fsl.compose

import androidx.activity.BackEventCompat
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateListOf
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.ui.NavDisplay
import org.junit.Assert.assertEquals
import org.junit.Test

class Navigation3MarksTest : MarkTestCase() {
    @Test
    fun aBackGestureThatIsTakenBackAddsNoStep() {
        val stack = mutableStateListOf("home")
        var composedOfHome = 0
        launch {
            NavDisplay(
                backStack = stack,
                onBack = { stack.removeLastOrNull() },
                entryProvider = { key ->
                    NavEntry(key) {
                        DisposableEffect(Unit) {
                            if (key == "home") composedOfHome += 1
                            onDispose {}
                        }
                        Screen(key)
                    }
                },
            )
        }.use { scenario ->
            awaitEquals("home") { screen }
            onMain { stack.add("detail") }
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
            assertEquals(2, composedOfHome)
            scenario.onActivity { it.onBackPressedDispatcher.dispatchOnBackCancelled() }
            letItSettle()
            assertEquals("detail", screen)
            assertEquals(listOf("home", "detail"), screenSteps())
            beginTheGesture()
            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            awaitEquals("home") { screen }
            assertEquals(listOf("home", "detail", "home"), screenSteps())
        }
    }

    private fun backEvent(progress: Float) = BackEventCompat(10f, 500f, progress, BackEventCompat.EDGE_LEFT)
}
