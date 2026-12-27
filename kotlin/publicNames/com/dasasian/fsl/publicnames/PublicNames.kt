package com.dasasian.fsl.publicnames

import java.io.File
import java.util.jar.JarFile
import kotlinx.validation.api.dump
import kotlinx.validation.api.filterOutNonPublic
import kotlinx.validation.api.loadApiFromJvmClasses
import org.junit.Assert.assertEquals

/**
 * Holds the public names of the module that `member` is in against `api/public-names.api`. The
 * names it has now are written to `build/public-names.api`.
 */
fun assertPublicNamesArePinned(member: Class<*>) {
    val compiled = File(member.protectionDomain!!.codeSource.location.toURI())
    val now = StringBuilder()
    if (compiled.isDirectory) {
        compiled.walk().filter { it.extension == "class" }.sortedBy { it.path }.map { it.inputStream() }
            .loadApiFromJvmClasses().filterOutNonPublic().dump(now)
    } else {
        JarFile(compiled).use { jar ->
            jar.entries().asSequence().filter { it.name.endsWith(".class") }.sortedBy { it.name }
                .map { jar.getInputStream(it) }
                .loadApiFromJvmClasses().filterOutNonPublic().dump(now)
        }
    }
    File("build").mkdirs()
    File("build/public-names.api").writeText(now.toString())
    val pinned = File("api/public-names.api").takeIf { it.exists() }?.readText().orEmpty()
    assertEquals("The public names changed. Meant so: copy build/public-names.api to api/", pinned, now.toString())
}
