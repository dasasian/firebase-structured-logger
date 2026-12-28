package com.dasasian.fsl.guide.examples.consent

import android.content.Context
import androidx.compose.material3.Switch
import androidx.compose.runtime.Composable
import androidx.core.content.edit
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL

@Composable
fun DiagnosticsSwitch(context: Context, sharesDiagnostics: Boolean) {
    Switch(
        checked = sharesDiagnostics,
        onCheckedChange = { agreed ->
            context.getSharedPreferences("privacy", Context.MODE_PRIVATE)
                .edit { putBoolean("sharesDiagnostics", agreed) }
            FSL.setConsent(if (agreed) Consent.GRANTED else Consent.NOT_GRANTED)
        },
    )
}
