package com.dasasian.fsl.compose

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.dasasian.fsl.FSL
import com.dasasian.fsl.fslAction
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

private class Till {
    var paid = 0
}

class ActionsTest : MarkTestCase() {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun click(tag: String) {
        compose.onNodeWithTag(tag).performClick()
        compose.waitForIdle()
    }

    @Test
    fun theStepIsAddedAndThenTheAppsCodeRunsOnEveryKindOfControl() {
        val stepsAsItRan = mutableListOf<String?>()
        var isSaved by mutableStateOf(false)
        var isAgreed by mutableStateOf(false)
        compose.setContent {
            Column {
                Button(onClick = fslAction("tap_pay") { stepsAsItRan += "paid" }, modifier = Modifier.testTag("pay")) {
                    Text("Pay")
                }
                Switch(
                    checked = isSaved,
                    onCheckedChange = fslAction("save_card") { isOn -> isSaved = isOn },
                    modifier = Modifier.testTag("save"),
                )
                Checkbox(
                    checked = isAgreed,
                    onCheckedChange = fslAction("agree") { isChecked -> isAgreed = isChecked },
                    modifier = Modifier.testTag("agree"),
                )
                DropdownMenuItem(
                    text = { Text("Refund") },
                    onClick = fslAction("refund") { stepsAsItRan += "refunded" },
                    modifier = Modifier.testTag("refund"),
                )
                Switch(
                    checked = false,
                    onCheckedChange = fslAction("ignores_the_value") { _ -> stepsAsItRan += "ignored" },
                    modifier = Modifier.testTag("ignore"),
                )
            }
        }
        val before = steps().size
        listOf("pay", "save", "agree", "refund", "ignore").forEach(::click)
        assertEquals(listOf("tap_pay", "save_card", "agree", "refund", "ignores_the_value"), steps().drop(before))
        assertEquals(listOf("paid", "refunded", "ignored"), stepsAsItRan)
        assertEquals(true to true, isSaved to isAgreed)
    }

    @Test
    fun anErrorThatTheActionThrowsHasTheStepInItsTrail() {
        lateinit var action: () -> Unit
        compose.setContent { action = fslAction("tap_pay") { error("declined") } }
        compose.waitForIdle()
        val before = steps().size
        val failure = runCatching { action() }.exceptionOrNull() as IllegalStateException
        FSL.error("payment failed", failure)
        assertEquals(listOf("tap_pay", "IllegalStateException"), steps().drop(before))
    }

    @Composable
    private fun Child(onClick: () -> Unit, wasComposed: () -> Unit) {
        SideEffect(wasComposed)
        Button(onClick) { Text("x") }
    }

    @Composable
    private fun ValueChild(onChange: (Boolean) -> Unit, wasComposed: () -> Unit) {
        SideEffect(wasComposed)
        Switch(false, onChange)
    }

    @Test
    fun aChildThatIsGivenAnActionIsNotComposedAgainWhenItsParentIs() {
        var turn by mutableStateOf(0)
        val till = Till()
        val compositions = IntArray(4)
        compose.setContent {
            SideEffect { compositions[0] += 1 }
            Text("$turn")
            Child(onClick = { till.paid += 1 }) { compositions[1] += 1 }
            Child(onClick = fslAction("tap_pay") { till.paid += 1 }) { compositions[2] += 1 }
            ValueChild(onChange = fslAction("save_card") { _ -> till.paid += 1 }) { compositions[3] += 1 }
        }
        compose.waitForIdle()
        repeat(3) {
            turn += 1
            compose.waitForIdle()
        }
        assertEquals(listOf(4, 1, 1, 1), compositions.toList())
    }
}
