package com.dasasian.fsl

internal object ErrorDescribing {
    fun errorType(error: Throwable): String = error.javaClass.name.substringAfterLast('.').replace('$', '.')

    fun description(error: Throwable): String =
        runCatching { error.message }.getOrNull()?.takeIf { it.isNotBlank() } ?: errorType(error)

    fun cause(error: Throwable): String? {
        val underlying = error.cause?.takeIf { it !== error } ?: return null
        return "${errorType(underlying)}: ${description(underlying)}"
    }

    fun payload(error: Throwable): LogPayload.ErrorPayload = LogPayload.ErrorPayload(
        message = description(error),
        stack = runCatching { error.stackTraceToString().trimEnd() }.getOrElse { errorType(error) },
        name = errorType(error),
        cause = cause(error),
    )

    /** For an error logged with a sentence only: the stack of the call that logged it. */
    fun payloadOfTheCall(message: String, frames: List<StackTraceElement>): LogPayload.ErrorPayload =
        LogPayload.ErrorPayload(
            message = message,
            stack = "java.lang.Error: $message" + frames.joinToString("") { "\n\tat $it" },
            name = "Error",
        )
}
