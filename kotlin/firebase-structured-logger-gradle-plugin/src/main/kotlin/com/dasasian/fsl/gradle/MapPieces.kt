package com.dasasian.fsl.gradle

import java.io.File

internal const val PIECES = 256
private const val LAYOUT_VERSION = 1

private val MAP_ID = Regex("# pg_map_id: ([0-9a-f]{64})")
private val CLASS_HEADER = Regex("(\\S+) -> (\\S+):")
private val SOURCE_FILE = Regex("\"id\":\"sourceFile\",\"fileName\":\"((?:[^\"\\\\]|\\\\.)*)\"")
private val METHOD_OF_ANOTHER_CLASS = Regex(" {4}(?:\\d+:\\d+:)?[^\\s:]+ ([^(]+)\\.[^.(]+\\(.*")

/** The id R8 gave this build, from the comments at the top of its mapping file. */
internal fun mapId(mapping: File): String? = mapping.useLines { lines ->
    lines.takeWhile { it.startsWith("#") }.firstNotNullOfOrNull { MAP_ID.matchEntire(it)?.groupValues?.get(1) }
}

/** FNV-1a, 32 bits, of the UTF-8 bytes of a shortened class name. */
internal fun pieceOf(shortenedName: String): Int {
    var hash = 0x811c9dc5.toInt()
    for (byte in shortenedName.encodeToByteArray()) {
        hash = (hash xor (byte.toInt() and 0xff)) * 0x01000193
    }
    return Integer.remainderUnsigned(hash, PIECES)
}

private class Section(val original: String, val shortened: String) {
    val text = StringBuilder()
    val otherClasses = mutableSetOf<String>()
}

/** Writes all [PIECES] pieces of [mapping] into [folder], `0.map` to `255.map`, and returns their bytes. */
internal fun writeMapPieces(mapping: File, folder: File): Long {
    val pieces = List(PIECES) { mutableListOf<Section>() }
    val sourceFiles = HashMap<String, String>()
    var section: Section? = null
    mapping.useLines { lines ->
        for (line in lines) {
            val header = if (line.startsWith(" ") || line.startsWith("#")) null else CLASS_HEADER.matchEntire(line)
            if (header != null) {
                section = Section(header.groupValues[1], header.groupValues[2])
                pieces[pieceOf(header.groupValues[2])].add(section)
            }
            val current = section ?: continue
            current.text.append(line).append('\n')
            if (line.startsWith("#")) {
                SOURCE_FILE.find(line)?.let { sourceFiles[current.original] = unescaped(it.groupValues[1]) }
            } else {
                METHOD_OF_ANOTHER_CLASS.matchEntire(line)?.let { current.otherClasses.add(it.groupValues[1]) }
            }
        }
    }
    folder.mkdirs()
    return pieces.withIndex().sumOf { (number, sections) ->
        val bytes = pieceJson(sections, sourceFiles).encodeToByteArray()
        File(folder, "$number.map").writeBytes(bytes)
        bytes.size.toLong()
    }
}

private fun pieceJson(sections: List<Section>, sourceFiles: Map<String, String>): String {
    val classes = sections.joinToString(",") { "${quoted(it.shortened)}:${quoted(it.text.toString())}" }
    val others = sections.flatMapTo(sortedSetOf<String>()) { it.otherClasses }
    val files = others.mapNotNull { name -> sourceFiles[name]?.let { "${quoted(name)}:${quoted(it)}" } }
    return "{\"x_fsl\":$LAYOUT_VERSION,\"classes\":{$classes},\"files\":{${files.joinToString(",")}}}"
}

private fun unescaped(json: String): String = json.replace(Regex("\\\\(.)"), "$1")

private fun quoted(text: String): String = buildString(text.length + 2) {
    append('"')
    for (character in text) {
        when {
            character == '"' -> append("\\\"")
            character == '\\' -> append("\\\\")
            character == '\n' -> append("\\n")
            character < ' ' -> append("\\u%04x".format(character.code))
            else -> append(character)
        }
    }
    append('"')
}
