package com.dasasian.fsl

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

sealed class StorageError(message: String? = null) : Exception(message) {
    class DiskFull : StorageError("No room")

    data object Locked : StorageError()
}

class ErrorTest : FSLTestCase() {
    @Test
    fun theTypeIsTheClassWithTheClassItIsDeclaredIn() {
        assertEquals("StorageError.DiskFull", ErrorDescribing.errorType(StorageError.DiskFull()))
        assertEquals("StorageError.Locked", ErrorDescribing.errorType(StorageError.Locked))
        assertEquals("IOException", ErrorDescribing.errorType(IOException()))
    }

    @Test
    fun theEntryHasTheAppsSentenceAndTheErrorsStackAsJavaWritesIt() {
        configure()
        val error = StorageError.DiskFull()
        error.initCause(IOException("write failed"))
        FSL.error("draft not saved", error)
        val entry = sent().single()
        assertEquals("draft not saved", entry.message)
        assertEquals("StorageError.DiskFull", entry.labels["errorType"])
        val payload = entry.error!!
        assertEquals("No room", payload.message)
        assertEquals("IOException: write failed", payload.cause)
        assertTrue(payload.stack, payload.stack.startsWith("com.dasasian.fsl.StorageError\$DiskFull: No room\n\tat "))
        assertTrue(payload.stack, "Caused by: java.io.IOException: write failed" in payload.stack)
    }

    @Test
    fun withNoErrorTheStackIsThatOfTheCall() {
        configure()
        FSL.error("sync failed")
        val entry = sent().single()
        assertEquals("Error", entry.labels["errorType"])
        val lines = entry.error!!.stack.split("\n")
        assertEquals("java.lang.Error: sync failed", lines[0])
        assertTrue(lines[1], lines[1].startsWith("\tat com.dasasian.fsl.ErrorTest.withNoErrorTheStackIsThatOfTheCall"))
        assertNull(entry.error?.cause)
    }

    @Test
    fun anErrorWhoseMessageThrowsOrIsBlankIsNamedByItsType() {
        class Broken : Exception() {
            override val message: String get() = error("no message")
        }
        assertEquals("ErrorTest.anErrorWhoseMessageThrowsOrIsBlankIsNamedByItsType.Broken", ErrorDescribing.description(Broken()))
        assertEquals("IOException", ErrorDescribing.description(IOException("  ")))
    }
}
