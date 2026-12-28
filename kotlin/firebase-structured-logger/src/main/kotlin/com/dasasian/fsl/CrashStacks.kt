package com.dasasian.fsl

import java.lang.reflect.InvocationTargetException

internal const val STACK_LINES_KEPT = 100

internal fun asTheAppThrewIt(error: Throwable): Throwable {
    val wrapped = (error.cause as? InvocationTargetException)?.cause
    val isAndroidsWrapper = error.javaClass == RuntimeException::class.java &&
        error.stackTrace.firstOrNull()?.className?.startsWith("com.android.internal.os.") == true
    return if (isAndroidsWrapper && wrapped != null) wrapped else error
}

internal fun withShortenedBlocks(javaStack: String): String {
    var linesOfTheBlock = 0
    return javaStack.lineSequence().filter { line ->
        if (line.trimStart().startsWith("at ")) {
            linesOfTheBlock += 1
        } else {
            linesOfTheBlock = 0
        }
        linesOfTheBlock <= STACK_LINES_KEPT
    }.joinToString("\n")
}

internal fun mainThreadFrames(trace: String, processId: Int): List<String> {
    val ofThisProcess = trace.indexOf("----- pid $processId ").let { if (it < 0) trace else trace.substring(it) }
    return ofThisProcess.lineSequence()
        .dropWhile { !(it.startsWith("\"main\" ") && " tid=1 " in it) }
        .takeWhile { it.isNotBlank() }
        .map { it.trim() }
        .filter { it.startsWith("at ") }
        .take(STACK_LINES_KEPT)
        .toList()
}

internal class NativeFrame(val offset: Long, val function: String, val file: String, val buildId: String) {
    val binary: String get() = file.substringAfterLast('/').substringAfterLast('!').replace(' ', '_').ifEmpty { "?" }

    val isOfTheApp: Boolean get() = file.startsWith("/data/app/") || file.startsWith("/data/data/")

    val line: String get() = "$binary ${buildId.ifEmpty { "-" }} 0x${java.lang.Long.toHexString(offset)} pc"

    val place: String
        get() {
            val name = function.substringBefore('(')
            val here = if (PLAIN_NAME.matches(name)) "$binary.$name" else "$binary+0x${java.lang.Long.toHexString(offset)}"
            return "at $here ($binary:1:1)"
        }

    private companion object {
        val PLAIN_NAME = Regex("[A-Za-z_~][A-Za-z0-9_~:.$]*")
    }
}

internal class NativeCrash(val signal: String, val frames: List<NativeFrame>) {
    val errorType: String get() = signal.ifEmpty { "Crash" }

    val stack: String
        get() {
            val firstLine = "$errorType: crash"
            val place = frames.firstOrNull { it.isOfTheApp } ?: frames.firstOrNull() ?: return firstLine
            return "$firstLine\n    ${place.place}"
        }

    val nativeStack: String? get() = frames.take(STACK_LINES_KEPT).joinToString("\n") { it.line }.ifEmpty { null }
}
