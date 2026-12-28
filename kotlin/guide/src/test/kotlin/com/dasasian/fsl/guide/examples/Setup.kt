package com.dasasian.fsl.guide.examples.setup

import android.app.Application
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL

class ShopApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        val saved = getSharedPreferences("privacy", MODE_PRIVATE)
        val info = packageManager.getPackageInfo(packageName, 0)
        FSL.configure(
            context = this,
            appId = "my-app",
            releaseId = "${info.versionName}+${info.longVersionCode}",
            consent = when {
                !saved.contains("sharesDiagnostics") -> Consent.PENDING
                saved.getBoolean("sharesDiagnostics", false) -> Consent.GRANTED
                else -> Consent.NOT_GRANTED
            },
            logFunction = FSL.httpsLogFunction("https://api.example.com/fsl-client-logs"),
        )
    }
}
