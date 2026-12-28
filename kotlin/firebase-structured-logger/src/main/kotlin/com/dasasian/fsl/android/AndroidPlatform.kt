package com.dasasian.fsl.android

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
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
import android.os.Process
import android.view.ViewTreeObserver
import com.dasasian.fsl.DiskFolder
import com.dasasian.fsl.Diagnostics
import com.dasasian.fsl.ErrorDescribing
import com.dasasian.fsl.FSLClient
import com.dasasian.fsl.Folder
import com.dasasian.fsl.Platform
import com.dasasian.fsl.ProcessExit
import java.io.File

internal class AndroidPlatform(private val context: Context) : Platform {
    private val main = Handler(Looper.getMainLooper())

    override val waitingFolder: Folder by lazy { DiskFolder(folderOfWaitingEntries(context)) }

    override val runsFolder: Folder by lazy { DiskFolder(folderOfRunRecords(context)) }

    override val processId: Int get() = Process.myPid()

    override fun pastExits(): List<ProcessExit> = try {
        context.getSystemService(ActivityManager::class.java)
            .getHistoricalProcessExitReasons(null, 0, 0)
            .filter { it.processName == Application.getProcessName() }
            .mapNotNull { exit ->
                val kind = when (exit.reason) {
                    ApplicationExitInfo.REASON_ANR -> ProcessExit.Kind.FREEZE
                    ApplicationExitInfo.REASON_CRASH_NATIVE -> ProcessExit.Kind.NATIVE_CRASH
                    else -> return@mapNotNull null
                }
                ProcessExit(exit.pid, exit.timestamp, kind) {
                    runCatching { exit.traceInputStream?.use { it.readBytes() } }.getOrNull()
                }
            }
    } catch (failure: RuntimeException) {
        Diagnostics.warning("Android's records of past runs could not be read: ${ErrorDescribing.errorType(failure)}")
        emptyList()
    }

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
internal fun folderOfWaitingEntries(context: Context, processName: String = Application.getProcessName()): File =
    folderOfThisProcess(context, "waiting", processName)

internal fun folderOfRunRecords(context: Context, processName: String = Application.getProcessName()): File =
    folderOfThisProcess(context, "runs", processName)

private fun folderOfThisProcess(context: Context, name: String, processName: String): File {
    val suffix = if (processName == context.packageName) "" else "-" + processName.replace(Regex("[^A-Za-z0-9._-]"), "_")
    return File(context.noBackupFilesDir, "com.dasasian.fsl/$name$suffix")
}

private class VisibilityCallbacks(private val client: FSLClient) : Application.ActivityLifecycleCallbacks {
    private val visibility =
        Visibility(client::enteredForeground, client::enteredBackground, client::windowCovered, client::windowShownAgain)

    override fun onActivityStarted(activity: Activity) = visibility.started(activity)

    override fun onActivityStopped(activity: Activity) = visibility.stopped(activity, activity.isChangingConfigurations)

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}

    override fun onActivityResumed(activity: Activity) {
        visibility.resumed(activity)
        if (client.hasLeavingMarks) afterFirstFrame(activity, client::forgetLeavingMarks)
    }

    override fun onActivityPaused(activity: Activity) = visibility.paused(activity)

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}

    override fun onActivityDestroyed(activity: Activity) {
        visibility.destroyed(activity)
        client.windowGone(activity)
    }

    /** Also after the first frame of a dialog that the activity opens as it is made. */
    private fun afterFirstFrame(activity: Activity, work: () -> Unit) {
        val decor = activity.window.decorView
        decor.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                decor.viewTreeObserver.removeOnPreDrawListener(this)
                decor.post(work)
                return true
            }
        })
    }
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
