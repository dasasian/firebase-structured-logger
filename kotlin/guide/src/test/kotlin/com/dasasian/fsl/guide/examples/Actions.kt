package com.dasasian.fsl.guide.examples.actions

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.dasasian.fsl.fslAction

@Composable
fun CheckoutControls(savesCard: Boolean, saveCard: (Boolean) -> Unit, pay: () -> Unit) {
    Column {
        Switch(checked = savesCard, onCheckedChange = fslAction("save_card") { isOn -> saveCard(isOn) })
        Button(onClick = fslAction("tap_pay") { pay() }) {
            Text("Pay")
        }
    }
}
