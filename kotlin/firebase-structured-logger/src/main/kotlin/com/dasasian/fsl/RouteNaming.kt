package com.dasasian.fsl

private val PLACEHOLDER = Regex("\\{([^{}]*)\\}")
private const val SENT_AS_IT_IS =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
private const val HEX = "0123456789ABCDEF"

/** How a route becomes `screen`, `route` and `path`, the same for both routers. */
internal object RouteNaming {
    fun labels(name: String?, pattern: String, valueOf: (String) -> String?): NavigationLabels {
        val whole = "/" + pattern.substringBefore('?').trimStart('/')
        val route = whole.replace(PLACEHOLDER) { ":" + it.groupValues[1] }
        val path = whole.replace(PLACEHOLDER) { placeholder ->
            val key = placeholder.groupValues[1]
            valueOf(key)?.let(::encodedAsUriComponent) ?: ":$key"
        }
        return NavigationLabels(screen = name ?: route, route = route, path = path)
    }

    /**
     * The package is what stands before the first part that begins with a capital. A serial name
     * with none, such as `checkout`, is a name as it is.
     */
    fun nameOfSerial(serialName: String): String {
        val parts = serialName.split('.')
        val first = parts.indexOfFirst { it.firstOrNull()?.isUpperCase() == true }
        return if (first < 0) serialName else parts.drop(first).joinToString(".")
    }

    fun patternOfSerial(serialName: String): String =
        "/" + nameOfSerial(serialName).split('.').joinToString("/") { part ->
            part.replaceFirstChar { it.lowercase() }
        }.trimStart('/')

    private fun encodedAsUriComponent(value: String): String = buildString {
        for (byte in value.encodeToByteArray()) {
            val character = byte.toInt().toChar()
            if (character in SENT_AS_IT_IS) {
                append(character)
            } else {
                append('%').append(HEX[byte.toInt() shr 4 and 0xF]).append(HEX[byte.toInt() and 0xF])
            }
        }
    }
}
