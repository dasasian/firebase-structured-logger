package com.dasasian.fsl.navigation2

import com.dasasian.fsl.publicnames.assertPublicNamesArePinned
import org.junit.Test

class PublicNamesTest {
    @Test
    fun thePublicNamesArePinned() =
        assertPublicNamesArePinned(Class.forName("com.dasasian.fsl.navigation2.FSLNavigation2"))
}
