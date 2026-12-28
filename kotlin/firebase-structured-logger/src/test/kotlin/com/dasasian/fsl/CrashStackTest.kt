package com.dasasian.fsl

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CrashStackTest {
    private val obfuscated = "r8-map-id-cd79bf8873f365d3fad3ec304d5851fe8a34420ef063dfea041f5c0057402048"

    @Test
    fun theMainThreadOfAFreezeKeepsTheShortenedNamesAndTheMapId() {
        for ((trace, processId) in listOf("anr-android12.txt" to 2380, "anr-android17.txt" to 3723)) {
            val frames = mainThreadFrames(recorded(trace).decodeToString(), processId)
            assertEquals(trace, "at java.lang.Thread.sleep(Native method)", frames.first())
            assertTrue(trace, "at b.c($obfuscated:4)" in frames)
            assertTrue(trace, "at probe.OtherBlock.onReceive($obfuscated:7)" in frames)
            assertEquals(trace, "at com.android.internal.os.ZygoteInit.main(ZygoteInit.java", frames.last().substringBeforeLast(':'))
            assertTrue(trace, frames.all { it.startsWith("at ") })
        }
    }

    @Test
    fun aTextWithNoMainThreadGivesNoFrames() {
        assertEquals(emptyList<String>(), mainThreadFrames("----- pid 7 at now -----\nnothing", 7))
    }

    @Test
    fun aTombstoneGivesTheSignalAndTheFramesOfTheThreadThatCrashed() {
        val expected = mapOf(
            "tombstone-segv-android12.pb" to "SIGSEGV",
            "tombstone-segv-android17.pb" to "SIGSEGV",
            "tombstone-abrt-android17.pb" to "SIGABRT",
        )
        for ((name, signal) in expected) {
            val crash = Tombstone.read(recorded(name))!!
            assertEquals(name, signal, crash.errorType)
            assertEquals(name, "libc.so", crash.frames.first().binary)
            assertEquals(name, "base.apk", crash.frames.first { it.isOfTheApp }.binary)
            assertTrue(name, crash.nativeStack!!.lines().first().matches(Regex("libc\\.so [0-9a-f]+ 0x[0-9a-f]+ pc")))
            assertTrue(name, crash.stack.matches(Regex("$signal: crash\n    at base\\.apk\\S+ \\(base\\.apk:1:1\\)")))
        }
    }

    @Test
    fun thePlaceOfANativeCrashIsTheAppsOwnFirstFrame() {
        val system = NativeFrame(0x10, "abort", "/apex/com.android.runtime/lib64/bionic/libc.so", "ab")
        val own = NativeFrame(0x45dc, "pay::Card::charge(int)", "/data/app/~~x==/a-y==/base.apk!libpay.so", "cd")
        val ownWithoutName = NativeFrame(0x45dc, "", "/data/app/~~x==/a-y==/lib/arm64/libpay.so", "")
        assertEquals("SIGABRT: crash\n    at libpay.so.pay::Card::charge (libpay.so:1:1)", NativeCrash("SIGABRT", listOf(system, own)).stack)
        assertEquals("SIGABRT: crash\n    at libpay.so+0x45dc (libpay.so:1:1)", NativeCrash("SIGABRT", listOf(system, ownWithoutName)).stack)
        assertEquals("SIGABRT: crash\n    at libc.so.abort (libc.so:1:1)", NativeCrash("SIGABRT", listOf(system)).stack)
        assertEquals("libc.so ab 0x10 pc\nlibpay.so - 0x45dc pc", NativeCrash("SIGABRT", listOf(system, ownWithoutName)).nativeStack)
    }

    @Test
    fun damagedBytesAreNoTombstone() {
        val whole = recorded("tombstone-segv-android17.pb")
        assertNull(Tombstone.read(ByteArray(0)))
        assertNull(Tombstone.read("no tombstone".encodeToByteArray()))
        assertNull(Tombstone.read(ByteArray(40) { -1 }))
        for (length in 0..whole.size step 97) Tombstone.read(whole.copyOf(length))
    }
}
