package com.dasasian.fsl.compose

import androidx.compose.foundation.text.BasicText
import androidx.compose.material.navigation.ModalBottomSheetLayout
import androidx.compose.material.navigation.bottomSheet
import androidx.compose.material.navigation.rememberBottomSheetNavigator
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.dasasian.fsl.navigation2.fslScreens
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Test

enum class Sort { NEWEST, OLDEST }

@Serializable data object TypedHome
@Serializable data class TypedOrder(val id: Int)
@Serializable data class TypedSearch(val query: String = "", val page: Int = 1)
@Serializable data class TypedList(val sort: Sort, val owner: String)
@Serializable @SerialName("Checkout") data class TypedCheckout(val step: Int)
@Serializable @SerialName("shop/basket") data class TypedBasket(val id: Long)
@Serializable data class TypedNamed(val id: Int) { companion object Factory }
@Serializable data class TypedSheet(val id: Int)

sealed interface Admin {
    @Serializable data class Users(val page: Int) : Admin
}

class Navigation2TypedScreensTest : MarkTestCase() {
    private lateinit var navigation: NavHostController

    private fun go(route: Any) {
        onMain { if (route is String) navigation.navigate(route) else navigation.navigate(route) }
        letItSettle()
    }

    private fun started(test: () -> Unit) {
        launch {
            val sheets = rememberBottomSheetNavigator()
            navigation = rememberNavController(sheets)
            fslScreens(navigation)
            ModalBottomSheetLayout(sheets) {
                NavHost(navigation, startDestination = TypedHome) {
                    composable<TypedHome> { BasicText("home") }
                    composable<TypedOrder> { BasicText("order") }
                    composable<TypedSearch> { BasicText("search") }
                    composable<TypedList> { BasicText("list") }
                    composable<TypedCheckout> { BasicText("checkout") }
                    composable<TypedBasket> { BasicText("basket") }
                    composable<TypedNamed> { BasicText("named") }
                    composable<Admin.Users> { BasicText("users") }
                    bottomSheet("sheet/{id}") { BasicText("sheet") }
                }
            }
        }.use {
            letItSettle()
            test()
        }
    }

    @Test
    fun aSerializableRouteIsNamedByItsSerialName() = started {
        assertEquals(Triple("TypedHome", "/typedHome", "/typedHome"), place())
        go(TypedOrder(42))
        assertEquals(Triple("TypedOrder", "/typedOrder/:id", "/typedOrder/42"), place())
        go(TypedNamed(3))
        assertEquals(Triple("TypedNamed", "/typedNamed/:id", "/typedNamed/3"), place())
        go(Admin.Users(2))
        assertEquals(Triple("Admin.Users", "/admin/users/:page", "/admin/users/2"), place())
        assertEquals(listOf("TypedHome", "TypedOrder", "TypedNamed", "Admin.Users"), screenSteps())
    }

    @Test
    fun aSerialNameWithNoDotIsASerialNameStill() = started {
        go(TypedCheckout(2))
        assertEquals(Triple("Checkout", "/checkout/:step", "/checkout/2"), place())
        go(TypedBasket(5))
        assertEquals(Triple("shop/basket", "/shop/basket/:id", "/shop/basket/5"), place())
    }

    @Test
    fun aValueWithADefaultIsLeftOutAndAnEnumIsFilledByName() = started {
        go(TypedSearch("tea", 3))
        assertEquals(Triple("TypedSearch", "/typedSearch", "/typedSearch"), place())
        go(TypedList(Sort.OLDEST, "a b@c/d"))
        assertEquals(Triple("TypedList", "/typedList/:sort/:owner", "/typedList/OLDEST/a%20b%40c%2Fd"), place())
    }

    @Test
    fun aBottomSheetDestinationIsAScreen() = started {
        go("sheet/4")
        assertEquals("/sheet/4", label("path"))
        onMain { navigation.popBackStack() }
        letItSettle()
        assertEquals(listOf("TypedHome", "/sheet/:id", "TypedHome"), screenSteps())
    }
}
