package com.dasasian.fsl.guide.examples.navigation3

import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.ui.NavDisplay
import com.dasasian.fsl.NavigationLabels
import com.dasasian.fsl.navigation3.fslScreens
import kotlinx.serialization.Serializable

@Serializable
data object Cart : NavKey

@Serializable
data class Product(val id: Int) : NavKey

@Composable
fun ShopNavigation() {
    val backStack = rememberNavBackStack(Cart)
    NavDisplay(
        backStack = backStack,
        onBack = { backStack.removeLastOrNull() },
        entryProvider = fslScreens(
            entryProvider<NavKey> {
                entry<Cart> { BasicText("Cart") }
                entry<Product> { BasicText("Product") }
            },
            adjust = { labels, key ->
                if (key is Product) labels.copy(screen = "Item", route = "/item/:id", path = "/item/${key.id}") else labels
            },
        ),
    )
}

val nameOfTheCart = NavigationLabels(screen = "Cart", route = "/cart", path = "/cart")
