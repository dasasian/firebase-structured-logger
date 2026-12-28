package com.dasasian.fsl.guide.examples.datasafety

import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL

fun diagnosticsAnswerChanged(agreed: Boolean) {
    FSL.setConsent(if (agreed) Consent.GRANTED else Consent.NOT_GRANTED)
}
