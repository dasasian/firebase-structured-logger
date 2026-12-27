package com.dasasian.fsl.compose

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup
import com.dasasian.fsl.fslScreen
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalMaterial3Api::class)
class WindowMarksTest : MarkTestCase() {
    private var isDialogOpen by mutableStateOf(false)
    private var isSheetOpen by mutableStateOf(false)
    private var isPopupOpen by mutableStateOf(false)

    @Test
    fun aDialogASheetAndAPopupAreInFrontAndTheScreenBeneathAgainWhenTheyGo() {
        launch {
            Screen("A") {
                if (isDialogOpen) Dialog(onDismissRequest = {}) { BasicText("dialog", Modifier.fslScreen("Dialog")) }
                if (isSheetOpen) {
                    ModalBottomSheet(onDismissRequest = {}) {
                        Box(Modifier.fillMaxWidth().height(200.dp).fslScreen("Sheet"))
                    }
                }
                if (isPopupOpen) Popup { BasicText("popup", Modifier.fslScreen("Popup")) }
            }
        }.use {
            awaitEquals("A") { screen }
            onMain { isDialogOpen = true }
            awaitEquals("Dialog") { screen }
            onMain { isDialogOpen = false }
            awaitEquals("A") { screen }
            onMain { isSheetOpen = true }
            awaitEquals("Sheet") { screen }
            letItSettle()
            onMain { isSheetOpen = false }
            awaitEquals("A") { screen }
            onMain { isPopupOpen = true }
            awaitEquals("Popup") { screen }
            onMain { isPopupOpen = false }
            awaitEquals("A") { screen }
            assertEquals(listOf("A", "Dialog", "A", "Sheet", "A", "Popup", "A"), screenSteps())
        }
    }

    @Test
    fun aScreenDrawnOverEverythingIsInFrontOfADialogThatDoesNotSaySoToo() {
        var doesTheDialogSaySo by mutableStateOf(false)
        launch {
            Box(Modifier.fslScreen("Locked", inFront = true).fillMaxWidth().height(100.dp)) {
                if (isDialogOpen) {
                    Dialog(onDismissRequest = {}) {
                        BasicText("dialog", Modifier.fslScreen("Forgot", inFront = doesTheDialogSaySo))
                    }
                }
            }
        }.use {
            awaitEquals("Locked") { screen }
            onMain { isDialogOpen = true }
            letItSettle()
            assertEquals("Locked", screen)
            onMain { doesTheDialogSaySo = true }
            awaitEquals("Forgot") { screen }
        }
    }
}
