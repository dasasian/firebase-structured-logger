package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RouteNamingTest {
    private fun labels(pattern: String, vararg values: Pair<String, String>, name: String? = null) =
        RouteNaming.labels(name, pattern, mapOf(*values)::get)

    @Test
    fun aRouteGivenAsTextIsNamedByItsPattern() {
        assertEquals(NavigationLabels("/order/:id", "/order/:id", "/order/42"), labels("order/{id}", "id" to "42"))
        assertEquals(NavigationLabels("/home", "/home", "/home"), labels("home"))
    }

    @Test
    fun whatStandsAfterTheQuestionMarkIsLeftOut() {
        assertEquals(
            NavigationLabels("/search/:query", "/search/:query", "/search/tea"),
            labels("search/{query}?page={page}", "query" to "tea", "page" to "2"),
        )
    }

    @Test
    fun aValueCanBeAPartOfASegment() {
        assertEquals(
            NavigationLabels("/file-:id.pdf", "/file-:id.pdf", "/file-42.pdf"),
            labels("file-{id}.pdf", "id" to "42"),
        )
    }

    @Test
    fun aValueIsPercentEncoded() {
        assertEquals("/q/a%2Fb%3Fc%20d%40e%25", labels("q/{q}", "q" to "a/b?c d@e%").path)
        assertEquals("/q/caf%C3%A9%F0%9F%98%80", labels("q/{q}", "q" to "café😀").path)
        assertEquals("/q/A-z_0.9!~*'()", labels("q/{q}", "q" to "A-z_0.9!~*'()").path)
    }

    @Test
    fun aValueThatIsNotGivenStaysItsName() {
        assertEquals("/order/:id", labels("order/{id}").path)
    }

    @Test
    fun theNameOfASerialNameHasNoPackage() {
        assertEquals("Order", RouteNaming.nameOfSerial("com.example.shop.Order"))
        assertEquals("Admin.Users", RouteNaming.nameOfSerial("com.example.Admin.Users"))
        assertEquals("Checkout", RouteNaming.nameOfSerial("Checkout"))
        assertEquals("order.v2", RouteNaming.nameOfSerial("order.v2"))
        assertEquals("/admin/users", RouteNaming.patternOfSerial("com.example.Admin.Users"))
        assertEquals("/orderDetail", RouteNaming.patternOfSerial("com.example.OrderDetail"))
    }

    @Test
    fun labelsWithNoScreenNameNothing() {
        assertNull(NamedScreen.of(NavigationLabels(route = "/a", path = "/a")))
    }
}
