package com.dasasian.fsl.android

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.TraversableNode
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.node.traverseAncestors
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import com.dasasian.fsl.FSLClient
import com.dasasian.fsl.NamedScreen

private object MarkTraverseKey

/**
 * Tells the logger of one mark. It is shown once some of it can be seen and its lifecycle owner is
 * resumed: a destination that a navigation library only previews, as the one beneath during a back
 * gesture, is never resumed. Once shown it stays while it can be seen.
 */
internal abstract class MarkNode :
    Modifier.Node(),
    GlobalPositionAwareModifierNode,
    CompositionLocalConsumerModifierNode,
    TraversableNode {

    override val traverseKey: Any get() = MarkTraverseKey

    private var isShown = false
    private var awaited: Lifecycle? = null
    private var activity: Activity? = null

    private val showWhenResumed = LifecycleEventObserver { _, event ->
        if (event == Lifecycle.Event.ON_RESUME) {
            stopAwaiting()
            show()
        }
    }

    protected open val isOfRouter: Boolean get() = false

    protected abstract fun tellShown(client: FSLClient, enclosing: List<Any>, window: Any?, owner: Any?)

    protected abstract fun tellChanged(client: FSLClient)

    protected abstract fun tellGone(client: FSLClient)

    fun contentChanged() {
        if (isShown) tellChanged(FSLClient.shared)
    }

    override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
        val bounds = coordinates.boundsInWindow()
        if (bounds.width <= 0f || bounds.height <= 0f) {
            stopAwaiting()
            if (isShown) {
                isShown = false
                tellGone(FSLClient.shared)
            }
            return
        }
        if (isShown || awaited != null) return
        val lifecycle = lifecycleOwner().lifecycle
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            show()
        } else {
            awaited = lifecycle
            if (isOfRouter) FSLClient.shared.routerScreenAwaited(this)
            lifecycle.addObserver(showWhenResumed)
        }
    }

    override fun onDetach() {
        stopAwaiting()
        if (!isShown) return
        isShown = false
        if (activity?.isBeingMadeAnew == true) {
            FSLClient.shared.markIsLeaving(this)
        } else {
            tellGone(FSLClient.shared)
        }
        activity = null
    }

    @Suppress("DEPRECATION")
    private fun lifecycleOwner(): LifecycleOwner = currentValueOf(LocalLifecycleOwner)

    private fun show() {
        activity = currentValueOf(LocalView).context.activity()
        val enclosing = mutableListOf<Any>()
        traverseAncestors(MarkTraverseKey) {
            enclosing += it
            true
        }
        val lifecycleOwner = lifecycleOwner()
        if (!isOfRouter) enclosing += lifecycleOwner
        isShown = true
        tellShown(FSLClient.shared, enclosing, activity, lifecycleOwner.takeUnless { it === activity })
    }

    private fun stopAwaiting() {
        val lifecycle = awaited ?: return
        lifecycle.removeObserver(showWhenResumed)
        awaited = null
        if (isOfRouter && !isShown && lifecycle.currentState != Lifecycle.State.RESUMED) {
            FSLClient.shared.routerScreenNoLongerAwaited(this)
        }
    }
}

/**
 * For a new configuration, or destroyed by the system to be made again when the person returns.
 * Compose lets go of its marks once the lifecycle says destroyed, before `isDestroyed` does.
 */
internal val Activity.isBeingMadeAnew: Boolean
    get() = isChangingConfigurations ||
        (!isFinishing && (this as? LifecycleOwner)?.lifecycle?.currentState == Lifecycle.State.DESTROYED)

internal tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

internal class ScreenMarkNode(
    var screen: NamedScreen,
    var coversTheOthers: Boolean,
    override val isOfRouter: Boolean,
) : MarkNode() {
    override fun tellShown(client: FSLClient, enclosing: List<Any>, window: Any?, owner: Any?) =
        client.screenAppeared(
            this, screen, enclosing, coversTheOthers, window, isOfRouter, owner.takeIf { isOfRouter })

    override fun tellChanged(client: FSLClient) = client.screenChanged(this, screen, coversTheOthers)

    override fun tellGone(client: FSLClient) = client.screenDisappeared(this)
}

internal class ViewMarkNode(var name: String) : MarkNode() {
    override fun tellShown(client: FSLClient, enclosing: List<Any>, window: Any?, owner: Any?) =
        client.viewAppeared(this, name, enclosing, window)

    override fun tellChanged(client: FSLClient) = client.viewChanged(this, name)

    override fun tellGone(client: FSLClient) = client.viewDisappeared(this)
}

internal data class ScreenMarkElement(
    val screen: NamedScreen,
    val coversTheOthers: Boolean,
    val isOfRouter: Boolean = false,
) : ModifierNodeElement<ScreenMarkNode>() {
    override fun create(): ScreenMarkNode = ScreenMarkNode(screen, coversTheOthers, isOfRouter)

    override fun update(node: ScreenMarkNode) {
        node.screen = screen
        node.coversTheOthers = coversTheOthers
        node.contentChanged()
    }
}

internal data class ViewMarkElement(val name: String) : ModifierNodeElement<ViewMarkNode>() {
    override fun create(): ViewMarkNode = ViewMarkNode(name)

    override fun update(node: ViewMarkNode) {
        node.name = name
        node.contentChanged()
    }
}
