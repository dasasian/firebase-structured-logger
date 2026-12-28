package com.dasasian.fsl.guide.examples.navigation2

import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.dasasian.fsl.navigation2.fslScreens
import kotlinx.serialization.Serializable

@Serializable
data class Order(val id: Int)

@Serializable
data class Invite(val email: String)

@Serializable
data object Orders

@Composable
fun AppNavigation() {
    val navController = rememberNavController()
    fslScreens(navController, adjust = { labels, _ ->
        if (labels.screen == "Invite") labels.copy(path = null) else labels
    })
    NavHost(navController, startDestination = Orders) {
        composable<Orders> { BasicText("Orders") }
        composable<Order> { BasicText("Order") }
        composable<Invite> { BasicText("Invite") }
    }
}
