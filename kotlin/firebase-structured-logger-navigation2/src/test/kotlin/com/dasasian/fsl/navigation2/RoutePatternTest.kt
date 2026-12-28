package com.dasasian.fsl.navigation2

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RoutePatternTest {
    @Test
    fun aRouteNumberedByItsTextIsGivenAsText() {
        assertTrue(isGivenAsText("order/{id}", "android-app://androidx.navigation/order/{id}".hashCode()))
        assertFalse(isGivenAsText("Checkout/{step}", "Checkout".hashCode() * 31 + "step".hashCode()))
    }

    @Test
    fun theSerialNameIsWhatStandsBeforeTheValues() {
        assertEquals("com.example.Order", serialNameIn("com.example.Order/{id}"))
        assertEquals("Checkout", serialNameIn("Checkout/{step}"))
        assertEquals("shop/checkout", serialNameIn("shop/checkout/{step}/{line}?q={q}"))
        assertEquals("com.example.Search", serialNameIn("com.example.Search?query={query}"))
        assertEquals("com.example.Home", serialNameIn("com.example.Home"))
    }
}
