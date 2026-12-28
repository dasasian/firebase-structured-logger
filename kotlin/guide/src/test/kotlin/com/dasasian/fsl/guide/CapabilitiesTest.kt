package com.dasasian.fsl.guide

import java.io.File
import java.util.Properties
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

private val kotlinFolder = File(System.getProperty("fsl.kotlin")!!)
private val examplesFolder = File(kotlinFolder, "guide/src/test/kotlin/com/dasasian/fsl/guide/examples")

private val namesAnAppDoesNotWrite = setOf(
    "InternalFslApi", "RouterAccess", "TestingAccess", "beginStep", "finishStep", "valueOf", "values",
    "copy", "component1", "component2", "component3", "equals", "hashCode", "toString",
)

private val namesOfThePlugin = listOf("com.dasasian.fsl", "fsl {", "bucket", "prefix", "FslMapTask", "variantName")

class CapabilitiesTest {
    private class Section(val title: String, val text: String) {
        val headings = text.lines().filter { it.startsWith("### ") }.map { it.removePrefix("### ") }
    }

    private val guide = File(kotlinFolder, "CAPABILITIES.md").readText()

    private val sections = guide.split("\n## ").drop(1).map { Section(it.substringBefore('\n'), it) }

    @Test
    fun everySectionHasTheFourHeadingsInOrder() {
        assertEquals(
            listOf(
                "Setup and sending", "Consent", "Google Play's data safety form", "Errors and warnings", "Breadcrumbs",
                "Screens and views", "Navigation 2", "Navigation 3", "Actions", "User and labels",
                "Feedback and attachments", "Crash and freeze reports", "Readable stacks", "Timing traces",
                "Entries that wait, are refused or dropped", "Testing what an app logs",
            ),
            sections.map { it.title },
        )
        for (section in sections) {
            assertEquals(section.title, listOf("Gives", "Fits when", "Add", "Mistakes"), section.headings)
        }
    }

    @Test
    fun noSectionPointsAtAnother() {
        val pointer = Regex(
            "\\bsee above\\b|\\bas mentioned\\b|\\bsee below\\b|\\bsee section\\b|\\bsection \"|\\bthe previous section\\b",
            RegexOption.IGNORE_CASE,
        )
        for (section in sections) {
            assertTrue("${section.title} points at another section", pointer.find(section.text) == null)
        }
    }

    @Test
    fun everyKotlinBlockIsTheTextOfACompiledExample() {
        val examples = examplesFolder.listFiles()!!.associate { file ->
            val text = file.readText()
            file.name to text.substring(text.indexOf("\nimport ") + 1).trimEnd()
        }
        val blocks = blocks("kotlin")
        for (block in blocks) {
            assertTrue("A kotlin block differs from every file in examples:\n$block", block in examples.values)
        }
        for ((name, example) in examples) {
            assertTrue("examples/$name is not a kotlin block of CAPABILITIES.md", example in blocks)
        }
    }

    @Test
    fun everyVersionInTheGuideIsTheOneThatIsPublished() {
        val properties = Properties().apply { File(kotlinFolder, "gradle.properties").inputStream().use(::load) }
        val named = Regex("(?:com\\.dasasian:[a-z0-9-]+:|id\\(\"com\\.dasasian\\.fsl\"\\) version \")([^\"]+)\"")
            .findAll(guide).map { it.groupValues[1] }.toList()
        assertTrue(named.size >= 4)
        for (version in named) assertEquals(properties.getProperty("fslVersion"), version)
    }

    @Test
    fun everyNameAnAppWritesIsInTheGuide() {
        val code = codeSpansAndBlocks()
        val names = listOf("", "-testing", "-navigation2", "-navigation3")
            .flatMap { publicNames(File(kotlinFolder, "firebase-structured-logger$it/api/public-names.api")) }
            .toSet()
        assertTrue(names.size > 70)
        val missing = (names + namesOfThePlugin).filterNot { name ->
            Regex("(?<![A-Za-z0-9_])" + Regex.escape(name) + "(?![A-Za-z0-9_])").containsMatchIn(code)
        }
        assertEquals("CAPABILITIES.md does not show these", emptyList<String>(), missing.sorted())
    }

    @Test
    fun theDocCommentOfFslNamesTheGuide() {
        val source = File(kotlinFolder, "firebase-structured-logger/src/main/kotlin/com/dasasian/fsl/FSL.kt").readText()
        val comment = Regex("/\\*\\*(?:(?!\\*/).)*\\*/\\s*public object FSL \\{", RegexOption.DOT_MATCHES_ALL).find(source)
        assertNotNull(comment)
        assertTrue("CAPABILITIES.md" in comment!!.value)
    }

    private fun blocks(language: String): List<String> =
        guide.split("\n```$language\n").drop(1).map { it.substringBefore("\n```") }

    private fun codeSpansAndBlocks(): String {
        val fenced = guide.split("```")
        val inBlocks = fenced.filterIndexed { index, _ -> index % 2 == 1 }
        val inSpans = fenced.filterIndexed { index, _ -> index % 2 == 0 }
            .flatMap { prose -> prose.split('`').filterIndexed { index, _ -> index % 2 == 1 } }
        return (inBlocks + inSpans).joinToString("\n")
    }

    /** The names of a module's `public-names.api` as Kotlin writes them: `getMessage` is `message`. */
    private fun publicNames(dump: File): List<String> {
        val names = mutableListOf<String>()
        var type = ""
        var isEnum = false
        for (line in dump.readLines()) {
            val words = line.trim().split(' ')
            val declared = words.indexOfFirst { it == "class" }
            if (declared >= 0) {
                type = words[declared + 1].substringAfterLast('/')
                isEnum = line.contains(": java/lang/Enum")
                val isFileOfFunctions = type.endsWith("Kt") || type.startsWith("FSL") && type != "FSL" && '$' !in type
                if (!isFileOfFunctions) names += type.substringAfterLast('$')
                continue
            }
            if (line.isBlank() || line.trim() == "}" || "synthetic" in words) continue
            if (type.substringBefore('$') in namesAnAppDoesNotWrite) continue
            val member = words.indexOfFirst { it == "fun" || it == "field" }
            val name = words[member + 1]
            if (name == "<init>" || name == "INSTANCE" || '$' in name) continue
            if (isEnum && name == "getEntries") continue
            names += if (words[member] == "fun" && name.startsWith("get") && name.length > 3 && name[3].isUpperCase()) {
                name.removePrefix("get").replaceFirstChar(Char::lowercaseChar)
            } else {
                name
            }
        }
        return names.filterNot { it in namesAnAppDoesNotWrite }
    }
}
