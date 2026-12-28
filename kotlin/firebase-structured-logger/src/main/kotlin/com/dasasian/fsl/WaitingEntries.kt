package com.dasasian.fsl

import java.io.FileNotFoundException
import java.io.IOException

internal class Entry(
    val payload: LogPayload,
    val writtenAtMillis: Long,
    val isFeedback: Boolean,
    val consentRefusalsBefore: Int,
    val resetsBefore: Int,
) {
    val id: String get() = payload.labels["clientEntryId"].orEmpty()
}

/** The sends of one entry that failed, and when it may be tried again. */
internal data class FailedSends(val count: Int, val lastAnswer: String, val nextSendAtMillis: Long?) {
    fun isDue(nowMillis: Long): Boolean {
        val next = nextSendAtMillis ?: return true
        val left = next - nowMillis
        val wasTheDateSetBack = left > waitMillis(count)
        return left <= EARLY_TIMER_TICK_MILLIS || wasTheDateSetBack
    }

    val json: Map<String, Any?>
        get() = buildMap {
            put("count", count)
            put("lastAnswer", lastAnswer)
            nextSendAtMillis?.let { put("nextSendAtMilliseconds", it) }
        }

    companion object {
        private val minutesToWaitAfterEach = listOf(1, 2, 4, 8, 16, 32, 60)
        private const val EARLY_TIMER_TICK_MILLIS = 1000L

        fun waitMillis(count: Int): Long =
            minutesToWaitAfterEach[count.coerceIn(1, minutesToWaitAfterEach.size) - 1] * 60_000L

        fun from(json: Any?): FailedSends? {
            val fields = json as? Map<*, *> ?: return null
            val count = fields["count"] as? Long ?: return null
            val lastAnswer = fields["lastAnswer"] as? String ?: return null
            return FailedSends(count.toInt(), lastAnswer, fields["nextSendAtMilliseconds"] as? Long)
        }
    }
}

internal data class StoredEntry(
    val payload: LogPayload,
    val attachmentNames: List<String>,
    val failedSends: FailedSends? = null,
) {
    fun encoded(): ByteArray {
        val fields = buildMap<String, Any?> {
            put("payload", payload.jsonObject)
            put("attachmentNames", attachmentNames)
            failedSends?.let { put("failedSends", it.json) }
        }
        return Json.write(fields).encodeToByteArray()
    }

    companion object {
        fun decoded(bytes: ByteArray): StoredEntry? = runCatching {
            val fields = Json.read(bytes.decodeToString())
            val payload = LogPayload.from(fields["payload"]) ?: return null
            val names = (fields["attachmentNames"] as? List<*>).orEmpty().filterIsInstance<String>()
            StoredEntry(payload, names, FailedSends.from(fields["failedSends"]))
        }.getOrNull()

        fun apartFromAttachments(payload: LogPayload): StoredEntry =
            StoredEntry(payload.copy(attachments = emptyMap()), payload.attachments.keys.toList())
    }
}

/**
 * The entries whose send has not succeeded, one file each, with the attachments of an entry in a
 * second file. An entry that cannot be written is kept in memory, for this run only. The limits
 * hold for both. Not safe for two threads at once.
 */
internal class WaitingEntries(private val folder: Folder) {
    private class InMemory(var entry: StoredEntry, var attachments: Map<String, ByteArray>)

    private data class Item(
        val id: String,
        val position: Long,
        val writtenAtMillis: Long,
        val isFeedback: Boolean,
        var bytes: Long = 0,
        var onlyInMemory: InMemory? = null,
        var failedSendsNotOnDisk: FailedSends? = null,
    ) {
        val entryFile: String get() = "${position}_${writtenAtMillis}_$id.${if (isFeedback) FEEDBACK_FILE else OTHER_FILE}"
        val attachmentsFile: String get() = "$id.$ATTACHMENTS_FILE"

        companion object {
            fun from(file: FileOfFolder): Item? {
                val kind = file.name.substringAfterLast('.')
                if (kind != FEEDBACK_FILE && kind != OTHER_FILE) return null
                val parts = file.name.substringBeforeLast('.').split("_")
                if (parts.size != 3) return null
                val position = parts[0].toLongOrNull() ?: return null
                val written = parts[1].toLongOrNull() ?: return null
                return Item(parts[2], position, written, kind == FEEDBACK_FILE, file.bytes)
            }
        }
    }

    class Found(
        val entry: StoredEntry,
        val isFeedback: Boolean,
        val writtenAtMillis: Long,
        val attachmentsInMemory: Map<String, ByteArray>?,
    )

    val attachments = AttachmentFiles(folder)
    val dropped = DroppedEntries(folder)
    private val items = mutableListOf<Item>()
    private var isLoaded = false
    private val idsBeingSent = mutableSetOf<String>()
    private val droppedWhileBeingSent = mutableMapOf<String, DropReason>()

    val count: Int get() = items.size

    val ids: List<String> get() = items.sortedBy { it.position }.map { it.id }

    fun contains(id: String): Boolean = find(id) != null

    fun load(nowMillis: Long) {
        if (isLoaded) return
        isLoaded = true
        val files = folder.files()
        items += files.mapNotNull(Item::from)
        val known = items.mapTo(HashSet()) { it.entryFile }
        for (item in items) {
            val attached = files.firstOrNull { it.name == item.attachmentsFile } ?: continue
            item.bytes += attached.bytes
            known += attached.name
        }
        for (file in files) {
            if (file.name !in known && file.name != DroppedEntries.FILE_NAME) folder.delete(file.name)
        }
        keepWithinLimits(nowMillis)
    }

    fun add(entry: Entry, nowMillis: Long) {
        load(nowMillis)
        val stored = StoredEntry.apartFromAttachments(entry.payload)
        val files = entry.payload.attachments
        val item = Item(entry.id, nextPosition, entry.writtenAtMillis, entry.isFeedback)
        try {
            val text = stored.encoded()
            folder.write(item.entryFile, text)
            item.bytes = text.size.toLong()
            write(files, item)
        } catch (failure: IOException) {
            Diagnostics.error("A log entry could not be saved, and waits in memory: ${ErrorDescribing.errorType(failure)}")
            item.onlyInMemory = InMemory(stored, files)
            item.bytes = sizeOf(files)
        }
        items += item
        keepWithinLimits(nowMillis)
    }

    fun addAttachments(entry: Entry, nowMillis: Long) {
        replace(entry.id, StoredEntry.apartFromAttachments(entry.payload))
        val item = find(entry.id) ?: return
        val files = entry.payload.attachments
        val inMemory = item.onlyInMemory
        if (inMemory != null) {
            inMemory.attachments = files
            item.bytes = sizeOf(files)
        } else {
            write(files, item)
        }
        keepWithinLimits(nowMillis)
    }

    private fun write(files: Map<String, ByteArray>, item: Item) {
        val attachedBytes = sizeOf(files)
        if (files.isEmpty() || item.bytes + attachedBytes > BYTE_LIMIT) return
        item.bytes += attachedBytes
        attachments.writeLater(files, item.attachmentsFile)
    }

    fun read(id: String): Found? {
        val item = find(id) ?: return null
        item.onlyInMemory?.let { return Found(it.entry, item.isFeedback, item.writtenAtMillis, it.attachments) }
        val text = try {
            folder.read(item.entryFile)
        } catch (failure: IOException) {
            if (failure is FileNotFoundException && folder.files().none { it.name == item.entryFile }) remove(id)
            return null
        }
        val entry = StoredEntry.decoded(text)
        if (entry == null) {
            Diagnostics.error("A waiting log entry is damaged and is deleted")
            remove(id)
            return null
        }
        return Found(entry, item.isFeedback, item.writtenAtMillis, null)
    }

    /** `null` for an entry that is only in memory. */
    fun attachmentsFile(id: String): String? = find(id)?.takeIf { it.onlyInMemory == null }?.attachmentsFile

    fun remove(id: String) {
        val item = find(id) ?: return
        items.remove(item)
        delete(item)
    }

    fun moveToBack(id: String) {
        val item = find(id) ?: return
        val moved = item.copy(position = nextPosition)
        if (moved.onlyInMemory == null) {
            try {
                folder.rename(item.entryFile, moved.entryFile)
            } catch (failure: IOException) {
                return
            }
        }
        items[items.indexOf(item)] = moved
    }

    fun keepOnlyFeedbackAndWithoutItsTrail(nowMillis: Long) {
        load(nowMillis)
        for (item in items.toList()) if (!item.isFeedback) remove(item.id)
        for (item in items.toList()) {
            val entry = read(item.id)?.entry ?: continue
            if (entry.payload.breadcrumbs == null) continue
            replace(item.id, entry.copy(payload = entry.payload.copy(breadcrumbs = null)))
        }
    }

    fun keepWithinLimits(nowMillis: Long) {
        for (item in items.toList()) {
            if (nowMillis - item.writtenAtMillis >= AGE_LIMIT_MILLIS) drop(item.id, DropReason.EXPIRED)
        }
        var bytes = items.sumOf { it.bytes }
        while (items.size > COUNT_LIMIT || bytes > BYTE_LIMIT) {
            val oldest = items.minWithOrNull(compareBy<Item> { it.writtenAtMillis }.thenBy { it.position }) ?: return
            bytes -= oldest.bytes
            drop(oldest.id, DropReason.NO_ROOM)
        }
    }

    fun isDue(id: String, nowMillis: Long): Boolean = failedSends(id)?.isDue(nowMillis) ?: true

    fun makeEveryEntryDue() {
        for (id in ids) {
            val failed = failedSends(id) ?: continue
            if (failed.nextSendAtMillis != null) keep(failed.copy(nextSendAtMillis = null), id)
        }
    }

    fun sendStarts(id: String) {
        idsBeingSent += id
    }

    fun sendNotMade(id: String) {
        idsBeingSent -= id
        droppedWhileBeingSent.remove(id)?.let { dropped.count(it, null) }
    }

    /**
     * A sent entry is removed, a refused one is removed and counted, and any other waits. One
     * that was dropped while it was being sent is counted only if it was not sent.
     */
    fun sendEnded(id: String, failure: SendFailure?, startedAtMillis: Long) {
        idsBeingSent -= id
        val reasonItWasDropped = droppedWhileBeingSent.remove(id)
        when {
            failure == null -> remove(id)
            reasonItWasDropped != null ->
                dropped.count(if (failure.isRefusal) DropReason.REFUSED else reasonItWasDropped, failure.answer)
            !contains(id) -> return
            failure.isRefusal -> {
                remove(id)
                dropped.count(DropReason.REFUSED, failure.answer)
            }
            else -> {
                val count = (failedSends(id)?.count ?: 0) + 1
                keep(FailedSends(count, failure.answer, startedAtMillis + FailedSends.waitMillis(count)), id)
            }
        }
    }

    /** Deletes an entry's attachments and has it sent without them from now on, naming them. */
    fun leaveOutAttachments(id: String, attachmentsFailed: String) {
        val item = find(id) ?: return
        val entry = read(id)?.entry ?: return
        val labels = entry.payload.labels + ("attachmentsFailed" to attachmentsFailed)
        attachments.deleteLater(item.attachmentsFile)
        item.onlyInMemory?.attachments = emptyMap()
        replace(id, entry.copy(payload = entry.payload.copy(labels = labels), attachmentNames = emptyList()))
    }

    fun clear() {
        attachments.waitUntilDone()
        folder.files().forEach { folder.delete(it.name) }
        items.clear()
        isLoaded = true
        idsBeingSent.clear()
        droppedWhileBeingSent.clear()
        dropped.reset()
    }

    private fun drop(id: String, reason: DropReason) {
        if (id in idsBeingSent) {
            droppedWhileBeingSent[id] = reason
            remove(id)
            return
        }
        val answer = failedSends(id)?.lastAnswer
        remove(id)
        dropped.count(reason, answer)
    }

    private fun find(id: String): Item? = items.firstOrNull { it.id == id }

    private val nextPosition: Long get() = (items.maxOfOrNull { it.position } ?: 0) + 1

    private fun failedSends(id: String): FailedSends? {
        val item = find(id) ?: return null
        item.failedSendsNotOnDisk?.let { return it }
        item.onlyInMemory?.let { return it.entry.failedSends }
        return runCatching { StoredEntry.decoded(folder.read(item.entryFile)) }.getOrNull()?.failedSends
    }

    private fun keep(failed: FailedSends, id: String) {
        val item = find(id) ?: return
        item.onlyInMemory?.let {
            it.entry = it.entry.copy(failedSends = failed)
            return
        }
        item.failedSendsNotOnDisk = failed
        val entry = read(id)?.entry ?: return
        try {
            folder.write(item.entryFile, entry.copy(failedSends = failed).encoded())
            item.failedSendsNotOnDisk = null
        } catch (failure: IOException) {
            Diagnostics.debug("The wait of a log entry could not be saved: ${ErrorDescribing.errorType(failure)}")
        }
    }

    private fun replace(id: String, entry: StoredEntry) {
        val item = find(id) ?: return
        item.onlyInMemory?.let {
            it.entry = entry
            return
        }
        try {
            folder.write(item.entryFile, entry.encoded())
        } catch (failure: IOException) {
            val files = attachments.read(item.attachmentsFile)
            delete(item)
            item.onlyInMemory = InMemory(entry, files)
        }
    }

    private fun delete(item: Item) {
        if (item.onlyInMemory != null) return
        folder.delete(item.entryFile)
        attachments.deleteLater(item.attachmentsFile)
    }

    private fun sizeOf(files: Map<String, ByteArray>): Long = files.values.sumOf { it.size.toLong() }

    companion object {
        const val COUNT_LIMIT = 50
        const val BYTE_LIMIT = 50_000_000L
        const val AGE_LIMIT_MILLIS = 7 * 24 * 60 * 60 * 1000L
        private const val FEEDBACK_FILE = "feedback"
        private const val OTHER_FILE = "entry"
        private const val ATTACHMENTS_FILE = "files"
    }
}
