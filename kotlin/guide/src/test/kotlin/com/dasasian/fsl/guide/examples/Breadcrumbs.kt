package com.dasasian.fsl.guide.examples.trail

import com.dasasian.fsl.FSL

fun restoreDraft(saved: String): Int? {
    FSL.bc.action("restore_draft")
    return try {
        saved.toInt()
    } catch (unreadable: NumberFormatException) {
        FSL.bc.handledError(unreadable)
        FSL.bc.state("draft_discarded")
        null
    }
}
