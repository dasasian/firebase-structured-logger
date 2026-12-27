package com.dasasian.fsl.android

import android.app.Activity
import android.app.Application
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.dasasian.fsl.DiskFolder
import com.dasasian.fsl.Diagnostics
import com.dasasian.fsl.ErrorDescribing
import com.dasasian.fsl.FSLClient
import com.dasasian.fsl.Folder
import com.dasasian.fsl.Platform
import java.io.File

internal class AndroidPlatform(private val context: Context) : Platform {
    private val main = Handler(Looper.getMainLooper())

    override val waitingFolder: Folder by lazy { DiskFolder(folderOfWaitingEntries(context)) }

    override val isDebuggable: Boolean
        get() = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0

    override val deviceLabels: Map<String, String> = mapOf(
        "platform" to "android",
        "deviceModel" to Build.MODEL,
        "osVersion" to Build.VERSION.RELEASE,
    )

    override fun startSignals(client: FSLClient) {
        listenForTheConnection(client)
        val application = context as? Application
            ?: return Diagnostics.warning("The background is not heard: the context has no Application")
        application.registerActivityLifecycleCallbacks(VisibilityCallbacks(client))
        application.registerComponentCallbacks(MemoryCallbacks(client))
    }

    override fun runLaterOnMain(work: () -> Unit) {
        main.post(work)
    }

    private fun listenForTheConnection(client: FSLClient) {
        try {
            val connectivity = context.getSystemService(ConnectivityManager::class.java)
            client.connectionStartsAs(connectivity.activeNetwork != null)
            connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    client.connectionChanged(isOnline = true)
                }

                override fun onLost(network: Network) {
                    client.connectionChanged(isOnline = false)
                }
            })
        } catch (failure: RuntimeException) {
            Diagnostics.warning("The connection is not heard: ${ErrorDescribing.errorType(failure)}")
        }
    }
}

/** The folder Android leaves out of backups. A process other than the main one has its own. */
internal fun folderOfWaitingEntries(context: Context, processName: String = Application.getProcessName()): File {
    val suffix = if (processName == context.packageName) "" else "-" + processName.replace(Regex("[^A-Za-z0-9._-]"), "_")
    return File(context.noBackupFilesDir, "com.dasasian.fsl/waiting$suffix")
}

private class VisibilityCallbacks(client: FSLClient) : Application.ActivityLifecycleCallbacks {
    private val visibility = Visibility(client::enteredForeground, client::enteredBackground)

    override fun onActivityStarted(activity: Activity) = visibility.started(activity)

    override fun onActivityStopped(activity: Activity) = visibility.stopped(activity, activity.isChangingConfigurations)

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}

    override fun onActivityResumed(activity: Activity) {}

    override fun onActivityPaused(activity: Activity) {}

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}

    override fun onActivityDestroyed(activity: Activity) {}
}

private class MemoryCallbacks(private val client: FSLClient) : ComponentCallbacks2 {
    override fun onTrimMemory(level: Int) {
        if (isMemoryShort(level)) client.memoryRanShort()
    }

    @Deprecated("Android calls it still, and no level of onTrimMemory replaces it from Android 14 on")
    override fun onLowMemory() {
        client.memoryRanShort()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {}
}
