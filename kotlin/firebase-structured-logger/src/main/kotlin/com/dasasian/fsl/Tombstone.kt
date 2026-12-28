package com.dasasian.fsl

internal object Tombstone {
    private const val THREAD_ID = 6
    private const val SIGNAL_INFO = 10
    private const val THREADS = 16
    private const val SIGNAL_NAME = 2
    private const val MAP_KEY = 1
    private const val MAP_VALUE = 2
    private const val CURRENT_BACKTRACE = 4
    private const val FRAME_RELATIVE_PC = 1
    private const val FRAME_FUNCTION_NAME = 4
    private const val FRAME_FILE_NAME = 6
    private const val FRAME_BUILD_ID = 8

    private const val VARINT = 0
    private const val FIXED_64 = 1
    private const val LENGTH_DELIMITED = 2
    private const val FIXED_32 = 5

    fun read(bytes: ByteArray): NativeCrash? = runCatching {
        var threadId = 0L
        var signal = ""
        val threads = LinkedHashMap<Long, Message>()
        Message(bytes, 0, bytes.size).forEachField { field ->
            when (field.number) {
                THREAD_ID -> threadId = field.number()
                SIGNAL_INFO -> field.message().forEachField { if (it.number == SIGNAL_NAME) signal = it.text() }
                THREADS -> {
                    var key = 0L
                    var thread: Message? = null
                    field.message().forEachField {
                        if (it.number == MAP_KEY) key = it.number()
                        if (it.number == MAP_VALUE) thread = it.message()
                    }
                    thread?.let { threads[key] = it }
                }
            }
        }
        val frames = mutableListOf<NativeFrame>()
        threads[threadId]?.forEachField { field ->
            if (field.number == CURRENT_BACKTRACE && frames.size < STACK_LINES_KEPT) frames += frame(field.message())
        }
        if (signal.isEmpty() && frames.isEmpty()) null else NativeCrash(signal, frames)
    }.getOrNull()

    private fun frame(message: Message): NativeFrame {
        var offset = 0L
        var function = ""
        var file = ""
        var buildId = ""
        message.forEachField {
            when (it.number) {
                FRAME_RELATIVE_PC -> offset = it.number()
                FRAME_FUNCTION_NAME -> function = it.text()
                FRAME_FILE_NAME -> file = it.text()
                FRAME_BUILD_ID -> buildId = it.text()
            }
        }
        return NativeFrame(offset, function, file, buildId)
    }

    private class Message(val bytes: ByteArray, val start: Int, val end: Int) {
        fun forEachField(take: (Field) -> Unit) {
            var position = start
            fun varint(): Long {
                var value = 0L
                for (shift in 0 until 64 step 7) {
                    require(position < end)
                    val byte = bytes[position++].toInt()
                    value = value or ((byte and 0x7f).toLong() shl shift)
                    if (byte and 0x80 == 0) return value
                }
                error("A varint of more than 64 bits")
            }
            while (position < end) {
                val tag = varint()
                val number = (tag ushr 3).toInt()
                when ((tag and 7).toInt()) {
                    VARINT -> take(Field(number, varint(), null))
                    FIXED_64 -> position += 8
                    FIXED_32 -> position += 4
                    LENGTH_DELIMITED -> {
                        val length = varint()
                        require(length >= 0 && length <= end - position)
                        take(Field(number, 0, Message(bytes, position, position + length.toInt())))
                        position += length.toInt()
                    }
                    else -> error("An unknown wire type")
                }
            }
            require(position == end)
        }
    }

    private class Field(val number: Int, private val varint: Long, private val inner: Message?) {
        fun number(): Long = varint

        fun message(): Message = requireNotNull(inner)

        fun text(): String = message().let { it.bytes.decodeToString(it.start, it.end) }
    }
}
