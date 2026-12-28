package com.dasasian.fsl

import java.util.Base64

/**
 * One entry as a `logFunction` takes it. An app that sends JSON writes [toJson], and an app that
 * calls a Firebase callable passes [jsonObject].
 */
public class LogPayload internal constructor(
    /** The entry's `message`: the sentence of an error, the text of a warning or of feedback. */
    public val message: String,
    /** The entry's `severity`. */
    public val severity: LogSeverity,
    /** Every label of the entry. A label with no value is not there. */
    public val labels: Map<String, String>,
    /**
     * The trail, oldest step first. `null` where the entry carries none: a repeat summary, and
     * feedback sent without consent.
     */
    public val breadcrumbs: List<Breadcrumb>? = null,
    /** The values given as `context`, as JSON holds them. Empty where the entry has none. */
    public val context: Map<String, Any?> = emptyMap(),
    /** What the entry says about its error. `null` for an entry that is not an error. */
    public val error: ErrorPayload? = null,
    /** The attachments that are sent, by name. One too large is not here. */
    public val attachments: Map<String, ByteArray> = emptyMap(),
    /**
     * The time the entry was written, as ISO 8601 in UTC. `null` on a first attempt, which gets
     * the server's time. An entry sent later has it, with the label `sentLate`, and a repeat
     * summary has the time of the last repeat it counts.
     */
    public val timestamp: String? = null,
    internal val dropped: DroppedReport? = null,
) {
    /** One step of the trail. */
    public class Breadcrumb internal constructor(
        /** When, in milliseconds since 1970. */
        public val timestamp: Long,
        /** What sort of step it is. */
        public val type: Kind,
        /** The screen, the action, the state or the error's type. */
        public val name: String,
        /** The `route` and `path` of a `nav` step, where the screen has them. Empty otherwise. */
        public val data: Map<String, String> = emptyMap(),
    ) {
        /** What sort of step it is. */
        public enum class Kind {
            /** A screen came in front. */
            NAV,

            /** The person did something the app marked. */
            ACTION,

            /** Something became so: the connection lost, the app in the background, memory short. */
            STATE,

            /** An error that reached the logger, or that the code handled. */
            ERROR;

            internal val wireName: String get() = name.lowercase()
        }

        internal val json: Map<String, Any?>
            get() = buildMap {
                put("timestamp", timestamp)
                put("type", type.wireName)
                put("name", name)
                if (data.isNotEmpty()) put("data", data)
            }

        internal companion object {
            fun from(json: Any?): Breadcrumb? {
                val fields = json as? Map<*, *> ?: return null
                val timestamp = fields["timestamp"] as? Long ?: return null
                val type = Kind.entries.firstOrNull { it.wireName == fields["type"] } ?: return null
                val name = fields["name"] as? String ?: return null
                return Breadcrumb(timestamp, type, name, textsOf(fields["data"]))
            }
        }
    }

    /** An entry's `jsonPayload.error`. */
    public class ErrorPayload internal constructor(
        /** The error's own message. */
        public val message: String,
        /** The stack of where the error was thrown, as Java writes it. */
        public val stack: String,
        /** The class, with the class it is declared in: `SaveError.DiskFull`. */
        public val name: String,
        /** The underlying error, if there is one. */
        public val cause: String? = null,
        /**
         * Of a crash in native code, the frames of the thread that crashed, one line each:
         * `<binary> <build id> 0x<offset> pc`.
         */
        public val nativeStack: String? = null,
    ) {
        internal val json: Map<String, Any?>
            get() = buildMap {
                put("message", message)
                put("stack", stack)
                put("name", name)
                cause?.let { put("cause", it) }
                nativeStack?.let { put("nativeStack", it) }
            }
    }

    /** The same content as [toJson], as maps, lists, texts, numbers and booleans. */
    public val jsonObject: Map<String, Any?>
        get() {
            val jsonPayload = buildMap<String, Any?> {
                breadcrumbs?.let { steps -> put("breadcrumbs", steps.map { it.json }) }
                if (context.isNotEmpty()) put("context", context)
                error?.let { put("error", it.json) }
                dropped?.let { report ->
                    put("droppedEntries", report.counts.json)
                    report.lastAnswer?.let { put("lastAnswer", it) }
                }
            }
            return buildMap {
                put("message", message)
                put("severity", severity.name)
                put("labels", labels)
                put("jsonPayload", jsonPayload)
                if (attachments.isNotEmpty()) {
                    put("attachments", attachments.mapValues { Base64.getEncoder().encodeToString(it.value) })
                }
                timestamp?.let { put("timestamp", it) }
            }
        }

    /** The entry as the log function's receiver reads it. Attachments are base64 texts. */
    public fun toJson(): String = Json.write(jsonObject)

    internal fun copy(
        labels: Map<String, String> = this.labels,
        breadcrumbs: List<Breadcrumb>? = this.breadcrumbs,
        attachments: Map<String, ByteArray> = this.attachments,
        timestamp: String? = this.timestamp,
    ): LogPayload = LogPayload(message, severity, labels, breadcrumbs, context, error, attachments, timestamp, dropped)

    internal fun markedSentLate(writtenAtMillis: Long): LogPayload =
        copy(labels = labels + ("sentLate" to "true"), timestamp = timestamp ?: iso8601Of(writtenAtMillis))

    internal fun namingAsFailed(attachmentNames: Collection<String>): LogPayload {
        if (attachmentNames.isEmpty()) return this
        val names = listOfNotNull(labels["attachmentsFailed"]) + attachmentNames
        return copy(labels = labels + ("attachmentsFailed" to names.joinToString(",")))
    }

    internal companion object {
        /**
         * Reads an entry that waited. Only `message` and `severity` have to be there, so that an
         * entry saved by another version is still sent; what this version does not know is left out.
         */
        fun from(json: Any?): LogPayload? {
            val fields = json as? Map<*, *> ?: return null
            val message = fields["message"] as? String ?: return null
            val severity = LogSeverity.entries.firstOrNull { it.name == fields["severity"] } ?: return null
            val jsonPayload = fields["jsonPayload"] as? Map<*, *>
            val error = jsonPayload?.get("error") as? Map<*, *>
            return LogPayload(
                message = message,
                severity = severity,
                labels = textsOf(fields["labels"]),
                breadcrumbs = (jsonPayload?.get("breadcrumbs") as? List<*>)?.mapNotNull(Breadcrumb::from),
                context = Json.plain(jsonPayload?.get("context") as? Map<*, *> ?: emptyMap<String, Any?>())
                    .let { plain -> (plain as Map<*, *>).entries.associate { it.key as String to it.value } },
                error = error?.let {
                    ErrorPayload(
                        message = it["message"] as? String ?: return@let null,
                        stack = it["stack"] as? String ?: return@let null,
                        name = it["name"] as? String ?: return@let null,
                        cause = it["cause"] as? String,
                        nativeStack = it["nativeStack"] as? String,
                    )
                },
                timestamp = fields["timestamp"] as? String,
            )
        }

        private fun textsOf(json: Any?): Map<String, String> = (json as? Map<*, *>).orEmpty()
            .entries.mapNotNull { (name, value) -> if (name is String && value is String) name to value else null }
            .toMap()
    }
}
