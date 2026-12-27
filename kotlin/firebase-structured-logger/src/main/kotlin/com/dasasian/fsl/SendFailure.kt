package com.dasasian.fsl

/** The status of an answer that is no success and no refusal. */
internal class LogNotAccepted(val status: Int) : Exception("log not accepted: $status")

/**
 * What a send failed with. `answer` is a status, or the class and code of an error, never an
 * error's message.
 */
internal class SendFailure(val answer: String, val isRefusal: Boolean, val tooLarge: Boolean) {
    companion object {
        private const val ANSWER_CHARACTERS_KEPT = 100
        private const val CALLABLE_EXCEPTION = "com.google.firebase.functions.FirebaseFunctionsException"
        private const val CALLABLE_REFUSAL = "INVALID_ARGUMENT"

        fun of(thrown: Throwable): SendFailure {
            var isRefusal = false
            var tooLarge = false
            val said = when {
                thrown is FSL.EntryRefused -> {
                    isRefusal = true
                    tooLarge = thrown.tooLarge
                    thrown.answer
                }
                thrown is LogNotAccepted -> thrown.status.toString()
                thrown.javaClass.name == CALLABLE_EXCEPTION -> {
                    val code = codeOfCallable(thrown)
                    isRefusal = code == CALLABLE_REFUSAL
                    listOfNotNull(ErrorDescribing.errorType(thrown), code).joinToString(" ")
                }
                else -> ErrorDescribing.errorType(thrown)
            }
            return SendFailure(said.take(ANSWER_CHARACTERS_KEPT), isRefusal, tooLarge)
        }

        private fun codeOfCallable(thrown: Throwable): String? = runCatching {
            (thrown.javaClass.getMethod("getCode").invoke(thrown) as? Enum<*>)?.name
        }.getOrNull()
    }
}
