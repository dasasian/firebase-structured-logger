package com.dasasian.fsl

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PayloadTest : FSLTestCase() {
    private enum class Size { LARGE }

    @Test
    fun contextIsReadAsTheCallIsMadeAndHeldAsJsonHoldsIt() {
        configure(Consent.PENDING)
        val items = mutableListOf("a")
        val itself = mutableMapOf<String, Any?>()
        itself["itself"] = itself
        FSL.warning(
            "with context",
            context = mapOf(
                "items" to items, "count" to 3, "ratio" to 0.5, "none" to null, "flag" to true, "size" to Size.LARGE,
                "bad" to Double.NaN, "deep" to itself, "other" to StringBuilder("text"),
            ),
        )
        items += "b"
        FSL.setConsent(Consent.GRANTED)
        val context = JSONObject(sent().single().toJson()).getJSONObject("jsonPayload").getJSONObject("context")
        assertEquals("""["a"]""", context.getJSONArray("items").toString())
        assertEquals(3, context.getInt("count"))
        assertEquals(0.5, context.getDouble("ratio"), 0.0)
        assertTrue(context.isNull("none") && context.has("none"))
        assertEquals("LARGE", context.getString("size"))
        assertEquals("NaN", context.getString("bad"))
        assertEquals("text", context.getString("other"))
    }

    @Test
    fun attachmentsAreBase64AndTheAppsBytesAreCopied() {
        configure(Consent.PENDING)
        val bytes = "content".encodeToByteArray()
        FSL.sendFeedback("files", attachments = mapOf("a.txt" to bytes))
        bytes.fill(0)
        val json = JSONObject(sent().single().toJson())
        assertEquals("Y29udGVudA==", json.getJSONObject("attachments").getString("a.txt"))
    }

    @Test
    fun anEntryThatWaitedKeepsEverythingItSaid() {
        configure()
        outbox.works = false
        client.navigatedTo("Cart", "/cart/:id", listOf("9"))
        FSL.error("failed", PaymentError("declined"), context = mapOf("total" to 12.5, "lines" to listOf(1)))
        sent()
        val first = outbox.refused.single()
        restart()
        outbox.works = true
        configure()
        val later = sent().single()
        assertEquals(first.labels, later.labels - "sentLate")
        assertEquals(first.jsonObject["jsonPayload"], later.jsonObject["jsonPayload"])
        assertEquals(mapOf("route" to "/cart/:id", "path" to "/cart/9"), later.breadcrumbs!!.single().data)
        assertEquals(first.error!!.stack, later.error!!.stack)
        assertEquals(12.5, later.context["total"])
    }
}
