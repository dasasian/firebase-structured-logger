package com.dasasian.fsl

import com.dasasian.fsl.publicnames.assertPublicNamesArePinned
import org.junit.Test

class PublicNamesTest {
    @Test
    fun thePublicNamesArePinned() = assertPublicNamesArePinned(FSL::class.java)
}
