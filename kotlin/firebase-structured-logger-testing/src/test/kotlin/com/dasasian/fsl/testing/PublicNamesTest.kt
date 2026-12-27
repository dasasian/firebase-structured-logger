package com.dasasian.fsl.testing

import com.dasasian.fsl.publicnames.assertPublicNamesArePinned
import org.junit.Test

class PublicNamesTest {
    @Test
    fun thePublicNamesArePinned() = assertPublicNamesArePinned(Capture::class.java)
}
