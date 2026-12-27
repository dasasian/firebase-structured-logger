package com.dasasian.fsl

import java.io.File
import kotlin.time.Duration.Companion.seconds
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LabelKeysTest : FSLTestCase() {
    private fun baseLabelKeys(): Set<String> {
        val types = File(System.getProperty("fsl.repository"), "typescript/src/shared/types.ts").readText()
        val list = types.substringAfter("BASE_LABEL_KEYS = [").substringBefore("]")
        return Regex("'([A-Za-z]+)'").findAll(list).map { it.groupValues[1] }.toSet()
    }

    @Test
    fun everyLabelFslWritesIsOneOfBaseLabels() {
        configure(maxAttachmentBytes = 1)
        FSL.setUser("u1")
        client.navigatedTo("Item", "/item/:id", listOf("7"))
        client.viewAppeared("view", "sheet")
        repeat(4) { FSL.error("same", PaymentError("declined")) }
        outbox.failures["bad"] = FSL.EntryRefused("400")
        FSL.warning("bad")
        FSL.sendFeedback("feedback", attachments = mapOf("large" to ByteArray(2)))
        FSL.configureTraces(mapOf("load" to TraceLimits(steps = mapOf("fetch" to 1.seconds))))
        FSL.trace("load") { it.step("fetch") { clock.advance(2.0) } }
        outbox.works = false
        FSL.warning("late")
        sent()
        outbox.works = true
        clock.advance(60.0)
        client.enteredBackground()
        val written = sent().flatMap { it.labels.keys }.toSet()
        assertTrue("sentLate" in written && "repeatCount" in written && "attachmentsFailed" in written && "step" in written)
        assertEquals(emptySet<String>(), written - baseLabelKeys())
    }
}
