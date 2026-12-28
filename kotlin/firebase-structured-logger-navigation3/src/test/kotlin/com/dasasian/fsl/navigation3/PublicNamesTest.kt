package com.dasasian.fsl.navigation3

import com.dasasian.fsl.publicnames.assertPublicNamesArePinned
import org.junit.Test

class PublicNamesTest {
    @Test
    fun thePublicNamesArePinned() =
        assertPublicNamesArePinned(Class.forName("com.dasasian.fsl.navigation3.FSLNavigation3"))
}
