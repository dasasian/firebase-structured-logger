package com.dasasian.fsl.guide.examples.feedback

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.dasasian.fsl.FSL
import com.dasasian.fsl.fslAction
import com.dasasian.fsl.fslScreen

@Composable
fun ReportAProblem(screenshot: ByteArray?) {
    var openedFrom by remember { mutableStateOf<Map<String, String?>?>(null) }
    var text by remember { mutableStateOf("") }
    Button(onClick = fslAction("open_report") { openedFrom = FSL.currentPlaceLabels() }) {
        Text("Report a problem")
    }
    openedFrom?.let { place ->
        Column(Modifier.fslScreen("Feedback")) {
            TextField(value = text, onValueChange = { text = it })
            Button(
                onClick = fslAction("send_report") {
                    val files = if (screenshot == null) emptyMap() else mapOf("screenshot.png" to screenshot)
                    FSL.sendFeedback(text, labels = place, attachments = files)
                    openedFrom = null
                },
            ) {
                Text("Send")
            }
        }
    }
}
