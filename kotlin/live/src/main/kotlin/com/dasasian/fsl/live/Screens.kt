package com.dasasian.fsl.live

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import com.dasasian.fsl.fslScreen

/** The screen the visit is on. It outlives an activity, as the visit does. */
internal val screenOfTheVisit = mutableStateOf<String?>(null)

@Composable
internal fun ScreenOfTheVisit() {
    val name = screenOfTheVisit.value ?: return
    key(name) {
        Box(Modifier.fillMaxSize().fslScreen(name)) { BasicText(name) }
    }
}
