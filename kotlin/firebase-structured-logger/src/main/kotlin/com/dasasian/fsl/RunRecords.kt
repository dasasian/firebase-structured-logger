package com.dasasian.fsl

import com.dasasian.fsl.LogPayload.Breadcrumb
import java.util.concurrent.ConcurrentHashMap

internal class RunRecord(
    val processId: Int,
    val startedAtMillis: Long,
    val labels: Map<String, String>,
    val trail: List<Breadcrumb>,
    val isAskingTheAppForFiles: Boolean,
) {
    fun holdsTheSameAs(other: RunRecord): Boolean =
        labels == other.labels &&
            isAskingTheAppForFiles == other.isAskingTheAppForFiles &&
            trail.size == other.trail.size &&
            trail.indices.all { isTheSameStep(trail[it], other.trail[it]) }

    private fun isTheSameStep(one: Breadcrumb, other: Breadcrumb): Boolean =
        one === other ||
            one.timestamp == other.timestamp && one.type == other.type && one.name == other.name && one.data == other.data

    fun encoded(): ByteArray = Json.write(
        mapOf(
            "processId" to processId,
            "startedAtMilliseconds" to startedAtMillis,
            "labels" to labels,
            "trail" to trail.map { it.json },
            "isAskingTheAppForFiles" to isAskingTheAppForFiles,
        ),
    ).encodeToByteArray()

    companion object {
        fun decoded(bytes: ByteArray): RunRecord? = runCatching {
            val fields = Json.read(bytes.decodeToString())
            RunRecord(
                processId = (fields["processId"] as Long).toInt(),
                startedAtMillis = fields["startedAtMilliseconds"] as Long,
                labels = (fields["labels"] as Map<*, *>).entries.associate { it.key as String to it.value as String },
                trail = (fields["trail"] as List<*>).mapNotNull(Breadcrumb::from),
                isAskingTheAppForFiles = fields["isAskingTheAppForFiles"] == true,
            )
        }.getOrNull()
    }
}

internal class SavedCrash(val fileName: String, val payload: LogPayload, val didItsRunAskForFiles: Boolean)

internal class RunRecords(private val folder: Folder) {
    private var hasMadeRoom = false
    private val crashesOfThisRun: MutableSet<String> = ConcurrentHashMap.newKeySet()

    fun write(record: RunRecord) {
        val name = fileName(record)
        if (!hasMadeRoom) {
            hasMadeRoom = true
            recordNames().filter { it != name }.dropLast(RUNS_KEPT - 1).forEach(folder::delete)
            folder.files().map { it.name }.filter { it.endsWith(".tmp") }.forEach(folder::delete)
        }
        try {
            folder.write(name, record.encoded())
        } catch (failure: Exception) {
            Diagnostics.error("The record for crash reports could not be written: ${ErrorDescribing.errorType(failure)}")
        }
    }

    fun recordOfTheRun(processId: Int, endedAtMillis: Long, currentStartedAtMillis: Long): RunRecord? = recordNames()
        .asReversed()
        .asSequence()
        .mapNotNull { name -> runCatching { RunRecord.decoded(folder.read(name)) }.getOrNull() }
        .firstOrNull { it.startedAtMillis <= endedAtMillis && it.startedAtMillis != currentStartedAtMillis }
        ?.takeIf { it.processId == processId }

    fun saveCrash(payload: LogPayload, atMillis: Long, didItsRunAskForFiles: Boolean) {
        val fields = mapOf("payload" to payload.jsonObject, "didItsRunAskForFiles" to didItsRunAskForFiles)
        val name = "$CRASH_PREFIX${padded(atMillis)}-${payload.labels["clientEntryId"]}.json"
        crashesOfThisRun += name
        folder.write(name, Json.write(fields).encodeToByteArray())
        crashNames().dropLast(WaitingEntries.COUNT_LIMIT).forEach(folder::delete)
    }

    fun crashesOfEarlierRuns(): List<SavedCrash> = crashNames().filter { it !in crashesOfThisRun }.mapNotNull { name ->
        val crash = runCatching {
            val fields = Json.read(folder.read(name).decodeToString())
            LogPayload.from(fields["payload"])?.let { SavedCrash(name, it, fields["didItsRunAskForFiles"] == true) }
        }.getOrNull()
        if (crash == null) folder.delete(name)
        crash
    }

    fun deleteCrash(crash: SavedCrash) = folder.delete(crash.fileName)

    fun deleteEveryRecordAndCrash() {
        (recordNames() + crashNames()).forEach(folder::delete)
    }

    fun delivered(): Set<String> = deliveredInOrder().toSet()

    fun rememberDelivered(fingerprint: String) {
        val newest = (deliveredInOrder() + fingerprint).takeLast(DELIVERIES_REMEMBERED)
        try {
            folder.write(DELIVERED_FILE, Json.write(mapOf("delivered" to newest)).encodeToByteArray())
        } catch (failure: Exception) {
            Diagnostics.error("A read crash record could not be noted: ${ErrorDescribing.errorType(failure)}")
        }
    }

    private fun deliveredInOrder(): List<String> = runCatching {
        (Json.read(folder.read(DELIVERED_FILE).decodeToString())["delivered"] as List<*>).filterIsInstance<String>()
    }.getOrDefault(emptyList())

    private fun recordNames(): List<String> = names(RECORD_PREFIX)

    private fun crashNames(): List<String> = names(CRASH_PREFIX)

    private fun names(prefix: String): List<String> =
        folder.files().map { it.name }.filter { it.startsWith(prefix) && it.endsWith(".json") }.sorted()

    private fun fileName(record: RunRecord): String =
        "$RECORD_PREFIX${padded(record.startedAtMillis)}-${record.processId}.json"

    private fun padded(millis: Long): String = millis.toString().padStart(15, '0')

    companion object {
        const val RUNS_KEPT = 5
        const val DELIVERIES_REMEMBERED = 50
        private const val RECORD_PREFIX = "run-"
        private const val CRASH_PREFIX = "crash-"
        private const val DELIVERED_FILE = "delivered.json"
    }
}
