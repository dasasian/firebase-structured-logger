package com.dasasian.fsl.gradle

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val EMPTY_PIECE = """{"x_fsl":1,"classes":{},"files":{}}"""

class MapPiecesTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val fixtures = File(System.getProperty("fsl.repository"), "go/testdata/r8maps")

    @Test
    fun `the pieces of the shared mapping are the ones the receivers read`() {
        val folder = temporary.newFolder("pieces")

        writeMapPieces(File(fixtures, "mapping.txt"), folder)

        val written = folder.listFiles()!!.associate { it.name to it.readText() }
        assertEquals((0 until PIECES).map { "$it.map" }.toSet(), written.keys)
        val shared = File(fixtures, "pieces").listFiles()!!.associate { it.name to it.readText() }
        assertEquals(shared, written.filterValues { it != EMPTY_PIECE })
    }

    @Test
    fun `a class is in the piece of the FNV-1a hash of its shortened name`() {
        assertEquals(0x811c9dc5u.toLong().mod(256L).toInt(), pieceOf(""))
        assertEquals(0xe40c292cu.toLong().mod(256L).toInt(), pieceOf("a"))
        assertEquals(0xbf9cf968u.toLong().mod(256L).toInt(), pieceOf("foobar"))
    }

    @Test
    fun `the id of a build is read from the comments at the top of its mapping`() {
        assertEquals(64, mapId(File(fixtures, "mapping.txt"))!!.length)
        val short = temporary.newFile("short.txt")
        short.writeText("# compiler: R8\n# pg_map_id: 1234567\na.B -> a.B:\n")
        assertNull(mapId(short))
    }
}
