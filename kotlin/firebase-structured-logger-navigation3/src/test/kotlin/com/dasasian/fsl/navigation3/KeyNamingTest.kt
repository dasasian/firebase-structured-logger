package com.dasasian.fsl.navigation3

import com.dasasian.fsl.NavigationLabels
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Test

private enum class Sort { NEWEST }

@Serializable private data class Order(val id: Int)
@Serializable private data class Search(val query: String = "", val tags: List<String>)
@Serializable private data class Mail(val to: String, val urgent: Boolean, val sort: Sort, val note: String?)
@Serializable private data object Home
@Serializable @SerialName("Checkout") private data class Renamed(val step: Int)
@Serializable private data class Line(val number: Int)
@Serializable private data class Nested(val line: Line, val id: Long)
@Serializable @JvmInline private value class OrderId(val value: String)
@Serializable private data class ByValueClass(val id: OrderId)
@Serializable private data class Named(val id: Int) { companion object Factory }
private sealed interface Admin { @Serializable data class Users(val page: Int) : Admin }
private data class NotSerializable(val id: Int)

class KeyNamingTest {
    private fun labels(screen: String, route: String, path: String = route) = NavigationLabels(screen, route, path)

    @Test
    fun everyRequiredValueFillsThePath() {
        assertEquals(labels("Order", "/order/:id", "/order/42"), KeyNaming.labelsOf(Order(42)))
        assertEquals(
            labels("Mail", "/mail/:to/:urgent/:sort/:note", "/mail/jane%40example.com/true/NEWEST/null"),
            KeyNaming.labelsOf(Mail("jane@example.com", true, Sort.NEWEST, null)),
        )
        assertEquals(labels("ByValueClass", "/byValueClass/:id", "/byValueClass/a%2Fb"), KeyNaming.labelsOf(ByValueClass(OrderId("a/b"))))
    }

    @Test
    fun aValueWithADefaultAndAListAreLeftOut() {
        assertEquals(labels("Search", "/search"), KeyNaming.labelsOf(Search("tea", listOf("green"))))
    }

    @Test
    fun aValueThatIsMadeOfMoreStaysItsName() {
        assertEquals(labels("Nested", "/nested/:line/:id", "/nested/:line/7"), KeyNaming.labelsOf(Nested(Line(1), 7)))
    }

    @Test
    fun theNameIsTheSerialNameWithoutThePackage() {
        assertEquals(labels("Home", "/home"), KeyNaming.labelsOf(Home))
        assertEquals(labels("Checkout", "/checkout/:step", "/checkout/2"), KeyNaming.labelsOf(Renamed(2)))
        assertEquals(labels("Admin.Users", "/admin/users/:page", "/admin/users/1"), KeyNaming.labelsOf(Admin.Users(1)))
        assertEquals(labels("Named", "/named/:id", "/named/3"), KeyNaming.labelsOf(Named(3)))
    }

    @Test
    fun aKeyThatIsNotSerializableSaysNothing() {
        assertEquals(NavigationLabels(), KeyNaming.labelsOf(NotSerializable(1)))
        assertEquals(NavigationLabels(), KeyNaming.labelsOf("home"))
        assertEquals(NavigationLabels(), KeyNaming.labelsOf(1 to 2))
        assertEquals(NavigationLabels(), KeyNaming.labelsOf(Sort.NEWEST))
    }
}
