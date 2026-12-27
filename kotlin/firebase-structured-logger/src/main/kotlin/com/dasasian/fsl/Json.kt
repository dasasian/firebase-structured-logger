package com.dasasian.fsl

import org.json.JSONArray
import org.json.JSONObject

internal object Json {
    private const val DEEPEST = 100

    fun write(fields: Map<String, Any?>): String = jsonObjectOf(fields).toString()

    fun read(text: String): Map<String, Any?> = plainMap(JSONObject(text))

    /** A copy made of texts, booleans, longs, finite doubles, lists, maps and `null` only. */
    fun plain(value: Any?, depth: Int = 0): Any? = when {
        value == null || value is String || value is Boolean || value is Long -> value
        value is Int || value is Short || value is Byte -> (value as Number).toLong()
        value is Number -> value.toDouble().let { if (it.isFinite()) it else it.toString() }
        value is Enum<*> -> value.name
        depth >= DEEPEST -> null
        value is Map<*, *> -> value.entries.associate { it.key.toString() to plain(it.value, depth + 1) }
        value is Iterable<*> -> value.map { plain(it, depth + 1) }
        value is Array<*> -> value.map { plain(it, depth + 1) }
        else -> value.toString()
    }

    private fun jsonObjectOf(fields: Map<*, *>): JSONObject {
        val result = JSONObject()
        for ((name, value) in fields) result.put(name as String, jsonValueOf(value))
        return result
    }

    private fun jsonValueOf(value: Any?): Any = when (value) {
        null -> JSONObject.NULL
        is Map<*, *> -> jsonObjectOf(value)
        is List<*> -> JSONArray().also { array -> value.forEach { array.put(jsonValueOf(it)) } }
        else -> value
    }

    private fun plainMap(source: JSONObject): Map<String, Any?> {
        val result = LinkedHashMap<String, Any?>()
        for (name in source.keys()) result[name] = plainValue(source.get(name))
        return result
    }

    private fun plainValue(value: Any): Any? = when (value) {
        JSONObject.NULL -> null
        is JSONObject -> plainMap(value)
        is JSONArray -> List(value.length()) { plainValue(value.get(it)) }
        is Int -> value.toLong()
        is Long, is String, is Boolean -> value
        is Number -> value.toDouble()
        else -> value.toString()
    }
}
