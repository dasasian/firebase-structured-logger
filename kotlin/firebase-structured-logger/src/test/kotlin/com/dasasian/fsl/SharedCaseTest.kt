package com.dasasian.fsl

import java.io.File
import java.time.Instant
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private typealias Fields = Map<String, Any?>

private class CaseFailure(reason: String) : Exception(reason)

private val casesFolder = File(System.getProperty("fsl.repository"), "payload-cases")

private fun plain(value: Any): Any? = when (value) {
    JSONObject.NULL -> null
    is JSONObject -> value.keys().asSequence().associateWith { plain(value.get(it)) }
    is JSONArray -> List(value.length()) { plain(value.get(it)) }
    is Number -> value.toDouble()
    else -> value
}

private fun read(text: String): Any? = plain(JSONObject(text))

@Suppress("UNCHECKED_CAST")
private fun Any?.fields(): Fields = this as Fields

private fun Any?.list(): List<Any?> = this as List<Any?>

private object CaseFormat {
    enum class Kind {
        TEXT, SECONDS, COUNT, NUMBER_OF_ENTRIES, FLAG, OBJECT, LIST, TEXT_LIST, TEXT_MAP, TEXT_OR_NULL_MAP, OUTCOME, REFUSAL
    }

    class Field(val kind: Kind, val optional: Boolean = false)

    private fun need(kind: Kind) = Field(kind)

    private fun may(kind: Kind) = Field(kind, optional = true)

    val steps: Map<String, Map<String, Field>> = mapOf(
        "screen" to mapOf("name" to need(Kind.TEXT), "route" to may(Kind.TEXT), "ids" to may(Kind.TEXT_MAP)),
        "openView" to mapOf("name" to need(Kind.TEXT)),
        "closeView" to mapOf("name" to need(Kind.TEXT)),
        "action" to mapOf("name" to need(Kind.TEXT)),
        "setUser" to mapOf("id" to need(Kind.TEXT), "labels" to may(Kind.TEXT_MAP)),
        "setLabels" to mapOf("labels" to need(Kind.TEXT_OR_NULL_MAP)),
        "clearUser" to emptyMap(),
        "error" to mapOf(
            "type" to need(Kind.TEXT), "message" to need(Kind.TEXT), "labels" to may(Kind.TEXT_MAP), "times" to may(Kind.COUNT),
        ),
        "warning" to mapOf("message" to need(Kind.TEXT), "labels" to may(Kind.TEXT_MAP), "times" to may(Kind.COUNT)),
        "feedback" to mapOf(
            "text" to need(Kind.TEXT), "labels" to may(Kind.TEXT_MAP), "placeLabels" to may(Kind.TEXT),
            "files" to may(Kind.TEXT_LIST), "times" to may(Kind.COUNT),
        ),
        "takePlaceLabels" to mapOf("as" to need(Kind.TEXT)),
        "step" to mapOf("name" to need(Kind.TEXT), "outcome" to need(Kind.OUTCOME), "startStep" to may(Kind.FLAG)),
        "offline" to emptyMap(),
        "online" to emptyMap(),
        "background" to emptyMap(),
        "foreground" to emptyMap(),
        "wait" to emptyMap(),
        "sends" to mapOf("work" to need(Kind.FLAG), "refusal" to may(Kind.REFUSAL)),
        "restart" to mapOf("releaseId" to may(Kind.TEXT)),
    )

    fun fits(value: Any?, kind: Kind): Boolean = when (kind) {
        Kind.TEXT -> value is String && value.isNotEmpty()
        Kind.SECONDS -> value is Double && value >= 0
        Kind.COUNT -> value is Double && value > 0 && value == Math.rint(value)
        Kind.NUMBER_OF_ENTRIES -> value is Double && value >= 0 && value == Math.rint(value)
        Kind.FLAG -> value is Boolean
        Kind.OBJECT -> value is Map<*, *>
        Kind.LIST -> value is List<*>
        Kind.TEXT_LIST -> value is List<*> && value.isNotEmpty() && value.all { it is String && it.isNotEmpty() }
        Kind.REFUSAL -> value == "entry" || value == "files"
        Kind.TEXT_MAP -> value is Map<*, *> && value.values.all { it is String }
        Kind.TEXT_OR_NULL_MAP -> value is Map<*, *> && value.values.all { it == null || it is String }
        Kind.OUTCOME -> value == "succeeds" || value == "fails" || value == "cancelled"
    }

    private fun check(value: Any?, fields: Map<String, Field>, place: String): Fields {
        if (value !is Map<*, *>) throw CaseFailure("$place is not an object")
        val found = value.fields()
        for (name in found.keys) if (name !in fields) throw CaseFailure("$place has an unknown field \"$name\"")
        for ((name, field) in fields) {
            if (name in found) {
                if (!fits(found[name], field.kind)) throw CaseFailure("$place has a wrong field \"$name\"")
            } else if (!field.optional) {
                throw CaseFailure("$place lacks the field \"$name\"")
            }
        }
        return found
    }

    fun checkCase(value: Any?): Fields {
        val found = check(
            value,
            mapOf("promise" to need(Kind.TEXT), "setup" to need(Kind.OBJECT), "steps" to need(Kind.LIST), "entries" to need(Kind.LIST)),
            "the case",
        )
        check(found["setup"], mapOf("appId" to need(Kind.TEXT), "releaseId" to need(Kind.TEXT)), "setup")
        val allSteps = found["steps"].list()
        if (allSteps.isEmpty()) throw CaseFailure("the case has no steps")
        var earlier = 0.0
        allSteps.forEachIndexed { index, step ->
            val place = "step ${index + 1}"
            val name = (step as? Map<*, *>)?.get("do") as? String
            val fields = steps[name] ?: throw CaseFailure("$place has an unknown step")
            val checked = check(step, fields + mapOf("atSeconds" to need(Kind.SECONDS), "do" to need(Kind.TEXT)), "$place ($name)")
            val time = checked["atSeconds"] as Double
            if (time < earlier) throw CaseFailure("$place goes back in time")
            earlier = time
        }
        found["entries"].list().forEachIndexed { index, entry -> checkEntry(entry, "expected entry ${index + 1}") }
        return found
    }

    private fun checkEntry(entry: Any?, place: String) {
        val checked = check(
            entry,
            mapOf(
                "severity" to need(Kind.TEXT), "message" to need(Kind.TEXT), "labels" to need(Kind.OBJECT),
                "breadcrumbs" to may(Kind.LIST), "carriesError" to may(Kind.FLAG), "timeSeconds" to may(Kind.SECONDS),
                "repeat" to may(Kind.OBJECT), "refusedFirst" to may(Kind.FLAG), "report" to may(Kind.OBJECT),
                "times" to may(Kind.COUNT),
            ),
            place,
        )
        for ((name, label) in checked["labels"].fields()) {
            if (name in PLATFORM_LABELS) throw CaseFailure("$place names the label \"$name\"")
            val kind = if (name == "firstSeen" || name == "lastSeen") Kind.SECONDS else Kind.TEXT
            if (!fits(label, kind)) throw CaseFailure("$place has a wrong label \"$name\"")
        }
        for (crumb in (checked["breadcrumbs"] as List<*>?).orEmpty()) {
            check(
                crumb,
                mapOf("type" to need(Kind.TEXT), "name" to need(Kind.TEXT), "atSeconds" to need(Kind.SECONDS), "data" to may(Kind.OBJECT)),
                "$place, a breadcrumb",
            )
        }
        checked["report"]?.let {
            check(
                it,
                mapOf(
                    "refused" to need(Kind.NUMBER_OF_ENTRIES), "expired" to need(Kind.NUMBER_OF_ENTRIES),
                    "noRoom" to need(Kind.NUMBER_OF_ENTRIES), "lastAnswer" to may(Kind.TEXT),
                ),
                "$place, report",
            )
        }
        checked["repeat"]?.let {
            check(it, mapOf("count" to need(Kind.COUNT), "firstSeen" to need(Kind.SECONDS), "lastSeen" to need(Kind.SECONDS)), "$place, repeat")
        }
    }
}

private val PLATFORM_LABELS =
    setOf("clientEntryId", "platform", "browser", "routeSource", "deviceModel", "deviceKind", "osVersion")

private class Session(private val appId: String, private var releaseId: String) {
    val clock = TestClock()
    val outbox = Outbox()
    private val folder = temporaryFolder()
    private lateinit var client: FSLClient
    private lateinit var platform: TestPlatform
    private var second = 0
    private val openViews = mutableListOf<Pair<String, Any>>()
    private val placeLabels = mutableMapOf<String, Map<String, String?>>()

    init {
        launch()
    }

    private fun launch() {
        openViews.clear()
        client = FSLClient(clock, runsTimers = false)
        platform = TestPlatform(folder)
        FSLClient.shared = client
        client.connectionStartsAs(true)
        client.appStartsInFront()
        client.configure(
            platform, appId, releaseId, Consent.GRANTED, LogSeverity.WARNING, RateLimitConfig(), 7_000_000, outbox.logFunction,
        )
    }

    fun end() {
        client.close()
        folder.deleteRecursively()
    }

    suspend fun moveClock(target: Double) {
        while (second + 1 <= target) {
            second += 1
            clock.set(second.toDouble())
            if (second % 60 == 0) client.minutePassed()
            client.settled()
        }
        clock.set(target)
    }

    suspend fun play(step: Fields) {
        @Suppress("UNCHECKED_CAST")
        val labels = (step["labels"] as Map<String, String?>?).orEmpty()
        val times = (step["times"] as Double?)?.toInt() ?: 1
        when (val name = step["do"] as String) {
            "screen" -> {
                @Suppress("UNCHECKED_CAST")
                val ids = (step["ids"] as Map<String, String>?).orEmpty()
                val route = step["route"] as String?
                val idsInTheRoutesOrder =
                    route.orEmpty().split("/").filter { it.startsWith(":") }.mapNotNull { ids[it.drop(1)] }
                client.navigatedTo(step["name"] as String, route, idsInTheRoutesOrder)
            }
            "openView" -> {
                val view = (step["name"] as String) to Any()
                client.viewAppeared(view.second, view.first, openViews.map { it.second })
                openViews += view
            }
            "closeView" -> {
                val index = openViews.indexOfLast { it.first == step["name"] }
                if (index < 0) throw CaseFailure("no view of that name is open")
                client.viewDisappeared(openViews.removeAt(index).second)
            }
            "takePlaceLabels" -> placeLabels[step["as"] as String] = FSL.currentPlaceLabels()
            "step" -> playTraceStep(step["name"] as String, step["outcome"] as String, step["startStep"] == true)
            "action" -> FSL.bc.action(step["name"] as String)
            "setUser" -> FSL.setUser(step["id"] as String, labels)
            "setLabels" -> FSL.setLabels(labels)
            "clearUser" -> FSL.clearUser()
            "error" -> {
                val type = step["type"] as String
                val message = step["message"] as String
                val error = caseErrors[type] ?: throw CaseFailure("the runner has no error of type $type")
                repeat(times) { FSL.error(message, error(message), labels) }
            }
            "warning" -> repeat(times) { FSL.warning(step["message"] as String, labels) }
            "feedback" -> {
                val place = (step["placeLabels"] as String?)?.let {
                    placeLabels[it] ?: throw CaseFailure("no labels were taken as $it")
                }.orEmpty()
                val files = (step["files"] as List<*>?).orEmpty().associate { it as String to "content".encodeToByteArray() }
                repeat(times) { FSL.sendFeedback(step["text"] as String, place + labels, files) }
            }
            "offline" -> client.connectionChanged(isOnline = false)
            "online" -> client.connectionChanged(isOnline = true)
            "background" -> client.enteredBackground()
            "foreground" -> client.enteredForeground()
            "wait" -> {}
            "sends" -> {
                outbox.works = step["work"] as Boolean
                outbox.refusal = step["refusal"] as String?
            }
            "restart" -> {
                releaseId = step["releaseId"] as String? ?: releaseId
                client.close()
                launch()
            }
            else -> throw CaseFailure("the runner cannot play the step $name yet")
        }
        platform.runMain()
        client.settled()
    }

    private fun playTraceStep(name: String, outcome: String, inTwoHalves: Boolean) {
        val thrown: Throwable? = when (outcome) {
            "fails" -> IllegalStateException("the step failed")
            "cancelled" -> CancellationException("cancelled")
            else -> null
        }
        val run = FSL.startTrace("case")
        try {
            if (inTwoHalves) return run.startStep(name).end(thrown)
            var reached: Throwable? = null
            try {
                run.step(name) { if (thrown != null) throw thrown }
            } catch (failure: Throwable) {
                reached = failure
            }
            if (reached !== thrown) throw CaseFailure("the step's error did not reach the caller unchanged")
        } finally {
            run.end()
        }
    }
}

private class Comparison {
    val mismatches = mutableListOf<String>()
    private val idsByName = mutableMapOf<String, String>()
    private val entryIds = mutableSetOf<String>()

    fun field(entry: Int, name: String, expected: Any?, actual: Any?) {
        if (expected == actual) return
        mismatches += "entry $entry: $name: expected ${expected ?: "nothing"}, actual ${actual ?: "nothing"}"
    }

    private fun seconds(time: Any?): Any? {
        if (time !is String) return time
        val instant = runCatching { Instant.parse(time) }.getOrNull()
        if (instant == null || !time.endsWith("Z")) return "not an ISO 8601 UTC time: $time"
        return (instant.toEpochMilli() - TestClock.SESSION_START_MILLIS) / 1000.0
    }

    fun entry(number: Int, expected: Fields, sent: Fields) {
        for (name in sent.keys) {
            if (name !in setOf("message", "severity", "labels", "jsonPayload", "timestamp")) {
                field(number, name, null, sent[name])
            }
        }
        val jsonPayload = sent["jsonPayload"].fields()
        for (name in jsonPayload.keys) {
            if (name !in setOf("breadcrumbs", "context", "error", "droppedEntries", "lastAnswer")) {
                field(number, "jsonPayload.$name", null, jsonPayload[name])
            }
        }
        field(number, "severity", expected["severity"], sent["severity"])
        field(number, "message", expected["message"], sent["message"])
        labels(number, expected["labels"].fields(), sent["labels"].fields())

        val actualCrumbs = (jsonPayload["breadcrumbs"] as List<*>?).orEmpty().map { crumb ->
            val relative = crumb.fields().toMutableMap()
            val milliseconds = relative.remove("timestamp") as Double
            relative["atSeconds"] = (milliseconds - TestClock.SESSION_START_MILLIS) / 1000.0
            relative
        }
        val wantedCrumbs = (expected["breadcrumbs"] as List<*>?).orEmpty()
        for (index in 0 until maxOf(wantedCrumbs.size, actualCrumbs.size)) {
            field(number, "breadcrumbs[$index]", wantedCrumbs.getOrNull(index), actualCrumbs.getOrNull(index))
        }
        field(number, "carriesError", expected["carriesError"] ?: false, jsonPayload["error"] != null)
        field(number, "timeSeconds", expected["timeSeconds"], seconds(sent["timestamp"]))

        var report = (jsonPayload["droppedEntries"] as Map<*, *>?)?.fields()
        if ((expected["report"] as Map<*, *>?)?.get("lastAnswer") != null && report != null) {
            report = report + ("lastAnswer" to jsonPayload["lastAnswer"])
        }
        field(number, "report", expected["report"], report)

        var context = (jsonPayload["context"] as Map<*, *>?)?.fields()
        (context?.get("repeat") as Map<*, *>?)?.fields()?.let {
            context = context!! + ("repeat" to it + ("firstSeen" to seconds(it["firstSeen"])) + ("lastSeen" to seconds(it["lastSeen"])))
        }
        field(number, "context", expected["repeat"]?.let { mapOf("repeat" to it) }, context)
    }

    private fun labels(number: Int, expected: Fields, sent: Fields) {
        val entryId = sent["clientEntryId"] as String?
        if (entryId == null || !entryIds.add(entryId)) mismatches += "entry $number: labels.clientEntryId: expected an id of its own"
        for (name in (expected.keys + sent.keys) - PLATFORM_LABELS) {
            val want = expected[name]
            if ((name == "repeatKey" || name == "repeatOf") && want is String) {
                id(number, "labels.$name", want, sent[name] as String?)
            } else {
                val isTime = name == "firstSeen" || name == "lastSeen"
                field(number, "labels.$name", want, if (isTime) seconds(sent[name]) else sent[name])
            }
        }
    }

    private fun id(number: Int, name: String, wanted: String, actual: String?) {
        if (actual == null) {
            mismatches += "entry $number: $name: expected the id $wanted, actual nothing"
            return
        }
        val bound = idsByName[wanted]
        if (bound != null) {
            if (bound != actual) mismatches += "entry $number: $name: expected the id $wanted again"
            return
        }
        idsByName.entries.firstOrNull { it.value == actual }?.let {
            mismatches += "entry $number: $name: expected a new id $wanted, actual the id ${it.key}"
        }
        idsByName[wanted] = actual
    }
}

private fun mismatchesPlaying(found: Fields): List<String> = runBlocking {
    val setup = found["setup"].fields()
    val session = Session(setup["appId"] as String, setup["releaseId"] as String)
    try {
        for (step in found["steps"].list()) {
            session.moveClock(step.fields()["atSeconds"] as Double)
            session.play(step.fields())
        }

        val expected = found["entries"].list().flatMap { entry ->
            val one = entry.fields()
            List((one["times"] as Double?)?.toInt() ?: 1) { one - "times" }
        }
        val delivered = session.outbox.delivered.map { read(it.toJson()).fields() }
        val comparison = Comparison()
        for (index in 0 until maxOf(expected.size, delivered.size)) {
            when {
                index >= delivered.size -> comparison.mismatches += "entry ${index + 1}: missing: ${expected[index]["message"]}"
                index >= expected.size -> comparison.mismatches += "entry ${index + 1}: not expected: ${delivered[index]["message"]}"
                else -> comparison.entry(index + 1, expected[index], delivered[index])
            }
        }

        val refusedIds = session.outbox.refused.mapNotNull { it.labels["clientEntryId"] }.toMutableSet()
        session.outbox.delivered.forEachIndexed { index, payload ->
            val wasRefused = refusedIds.remove(payload.labels["clientEntryId"])
            val wanted = expected.getOrNull(index)?.get("refusedFirst") ?: false
            comparison.field(index + 1, "refusedFirst", wanted, wasRefused)
        }
        refusedIds -= session.outbox.refusedForGood
        if (refusedIds.isNotEmpty()) comparison.mismatches += "an entry that failed was never delivered"
        comparison.mismatches
    } finally {
        session.end()
    }
}

class SharedCaseTest {
    @Test
    fun theSharedCases() {
        val files = casesFolder.listFiles { file -> file.name.endsWith(".json") }.orEmpty().sortedBy { it.name }
        assertFalse("no shared case in $casesFolder", files.isEmpty())
        val failures = mutableListOf<String>()
        for (file in files) {
            try {
                val found = CaseFormat.checkCase(read(file.readText()))
                val wrong = mismatchesPlaying(found)
                if (wrong.isNotEmpty()) failures += "${file.name}: ${found["promise"]}\n  ${wrong.joinToString("\n  ")}"
            } catch (failure: Exception) {
                failures += "${file.name}: $failure"
            }
        }
        println("Shared cases: ${files.size - failures.size} of ${files.size} passed")
        assertTrue("${failures.size} of ${files.size} shared cases failed\n${failures.joinToString("\n")}", failures.isEmpty())
    }

    @Test
    fun theFormatCheckRefusesWhatItDoesNotKnow() {
        val wait = mapOf("atSeconds" to 0.0, "do" to "wait")
        val good: Fields = mapOf(
            "promise" to "p",
            "setup" to mapOf("appId" to "a", "releaseId" to "r"),
            "steps" to listOf(wait),
            "entries" to emptyList<Any>(),
        )
        CaseFormat.checkCase(good)
        val entry = mapOf("severity" to "ERROR", "message" to "m", "labels" to emptyMap<String, Any>())
        val bad = listOf(
            good + ("steps" to listOf(mapOf("atSeconds" to 0.0, "do" to "teleport"))),
            good + ("steps" to listOf(wait + ("forever" to true))),
            good + ("entries" to listOf(entry + ("colour" to "red"))),
        )
        for (case in bad) assertThrows(CaseFailure::class.java) { CaseFormat.checkCase(case) }
    }
}
