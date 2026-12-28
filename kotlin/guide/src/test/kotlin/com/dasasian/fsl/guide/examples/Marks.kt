package com.dasasian.fsl.guide.examples.marks

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.dasasian.fsl.fslScreen
import com.dasasian.fsl.fslView

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrderScreen(orderId: String, showsHelp: Boolean, isLocked: Boolean, closeHelp: () -> Unit) {
    Box(Modifier.fillMaxSize().fslScreen("Order", route = "/orders/:id", ids = listOf(orderId))) {
        BasicText("Total", Modifier.fslView("OrderSummary"))
        if (showsHelp) {
            ModalBottomSheet(onDismissRequest = closeHelp) {
                BasicText("Help", Modifier.fslScreen("Help"))
            }
        }
        if (isLocked) {
            Box(Modifier.fillMaxSize().fslScreen("Locked", inFront = true))
        }
    }
}
