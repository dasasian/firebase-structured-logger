package com.dasasian.fsl.compose

import androidx.compose.runtime.Composable
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.scene.SceneStrategy
import androidx.navigation3.ui.NavDisplay

/** This Navigation 3 takes a list of scene strategies. */
@Composable
fun NavDisplayOfThisRun(
    backStack: MutableList<NavKey>,
    strategy: SceneStrategy<NavKey>,
    entryProvider: (NavKey) -> NavEntry<NavKey>,
) = NavDisplay(
    backStack = backStack,
    onBack = { backStack.removeLastOrNull() },
    sceneStrategies = listOf(strategy),
    entryProvider = entryProvider,
)
