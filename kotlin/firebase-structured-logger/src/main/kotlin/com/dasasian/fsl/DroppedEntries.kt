package com.dasasian.fsl

import java.io.IOException

/** How many entries the client gave up on, by why, as `jsonPayload.droppedEntries` holds them. */
internal data class DroppedCounts(val refused: Long = 0, val expired: Long = 0, val noRoom: Long = 0) {
    val total: Long get() = refused + expired + noRoom

    val json: Map<String, Any?> get() = mapOf("refused" to refused, "expired" to expired, "noRoom" to noRoom)

    fun without(reported: DroppedCounts) = DroppedCounts(
        maxOf(0, refused - reported.refused),
        maxOf(0, expired - reported.expired),
        maxOf(0, noRoom - reported.noRoom),
    )
}

internal data class DroppedReport(val counts: DroppedCounts, val lastAnswer: String?)

internal enum class DropReason {
    REFUSED, EXPIRED, NO_ROOM;

    fun addedTo(counts: DroppedCounts): DroppedCounts = when (this) {
        REFUSED -> counts.copy(refused = counts.refused + 1)
        EXPIRED -> counts.copy(expired = counts.expired + 1)
        NO_ROOM -> counts.copy(noRoom = counts.noRoom + 1)
    }
}

/**
 * What has been dropped and not yet reported, in a file beside the waiting entries, or in memory
 * where that cannot be written.
 */
internal class DroppedEntries(private val folder: Folder) {
    private var cached: DroppedReport? = null
    private var isLoaded = false
    private var hasWarned = false
    var isCounting = true

    /** `null` when there is nothing to report. */
    val report: DroppedReport?
        get() {
            if (!isLoaded) {
                isLoaded = true
                cached = runCatching {
                    val fields = Json.read(folder.read(FILE_NAME).decodeToString())
                    fun count(name: String) = fields[name] as? Long ?: 0
                    DroppedReport(
                        DroppedCounts(count("refused"), count("expired"), count("noRoom")),
                        fields["lastAnswer"] as? String,
                    )
                }.getOrNull()
            }
            return cached
        }

    fun count(reason: DropReason, answer: String?) {
        if (!hasWarned) {
            hasWarned = true
            Diagnostics.warning("A log entry that was not sent is dropped (${reason.name})")
        }
        if (!isCounting) return
        val before = report ?: DroppedReport(DroppedCounts(), null)
        store(DroppedReport(reason.addedTo(before.counts), answer ?: before.lastAnswer))
    }

    /** For a report that arrived or was refused: what was dropped since it was written stays. */
    fun subtract(reported: DroppedCounts) {
        val before = report ?: return
        val remaining = before.copy(counts = before.counts.without(reported))
        store(remaining.takeIf { it.counts.total > 0 })
    }

    fun forget() {
        if (report != null) store(null)
    }

    fun reset() {
        store(null)
        hasWarned = false
    }

    private fun store(report: DroppedReport?) {
        cached = report
        isLoaded = true
        if (report == null) {
            folder.delete(FILE_NAME)
            return
        }
        val fields = report.counts.json + listOfNotNull(report.lastAnswer?.let { "lastAnswer" to it })
        try {
            folder.write(FILE_NAME, Json.write(fields).encodeToByteArray())
        } catch (failure: IOException) {
            Diagnostics.error("The count of dropped log entries could not be saved: ${ErrorDescribing.errorType(failure)}")
        }
    }

    companion object {
        const val FILE_NAME = "dropped.json"
    }
}
