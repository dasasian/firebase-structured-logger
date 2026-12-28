package com.dasasian.fsl.gradle

import java.io.File
import java.util.concurrent.TimeUnit
import org.gradle.api.GradleException
import org.gradle.api.logging.Logging

private const val PATH_TO_GCLOUD = "FSL_GCLOUD"
private const val KEY_FILE_VARIABLE = "GOOGLE_APPLICATION_CREDENTIALS"
private const val DEPRECATED_KEY_FILE_VARIABLE = "FIREBASE_SERVICE_ACCOUNT_PATH"
private const val CREDENTIALS_OF_ONE_GCLOUD_PROCESS = "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE"
private const val SECONDS_A_LOGIN_SHELL_MAY_TAKE = 30L
private const val ENVIRONMENT_FOLLOWS = "\u0001fsl-environment\u0001"

private val isWindows = System.getProperty("os.name").startsWith("Windows")

/** The `gcloud` of the person, which uploads with their login, a key file or a CI's own sign-in. */
internal class Gcloud(private val program: String, private val environment: Map<String, String>) {
    /** Uploads the folder [tree] to the top of [bucket], compressed on the way and stored as it is. */
    fun upload(tree: File, bucket: String, scratch: File) {
        val key = keyFile(environment)
        val command = listOf(
            program, "--quiet", "storage", "cp", "--recursive", "--gzip-in-flight-all",
            "--content-type=application/json", tree.path, "gs://$bucket/",
        )
        val output = File(scratch, "gcloud.out")
        val errors = File(scratch, "gcloud.err")
        val builder = ProcessBuilder(command).redirectOutput(output).redirectError(errors)
        builder.environment().clear()
        builder.environment().putAll(environment)
        if (key != null) builder.environment()[CREDENTIALS_OF_ONE_GCLOUD_PROCESS] = key.first.path
        val process = builder.start()
        process.outputStream.close()
        if (process.waitFor() == 0) return
        val said = withoutHomeFolder(errors.readText())
        val lines = said.lines().filter { it.isNotBlank() }
        val failures = lines.filter { it.startsWith("ERROR") }
        val cause = failures.take(3).ifEmpty { lines.takeLast(3) }.joinToString(" ").replace("ERROR: ", "")
        throw GradleException("fsl: the upload of the map to gs://$bucket failed. gcloud said: $cause ${whatToDo(said, key?.second)}")
    }

    private fun whatToDo(errors: String, keyVariable: String?): String {
        fun mentions(vararg parts: String) = parts.any { it in errors }
        return when {
            mentions("PERMISSION_DENIED", "HTTPError 403", "does not have permission", "does not have storage.") -> {
                val who = keyVariable?.let { "the service account of the key file named by $it" }
                    ?: "the account gcloud is signed in as"
                "Give the role roles/storage.objectUser on the bucket to $who."
            }
            mentions("Reauthentication", "problem reauthenticating", "active account", "valid credentials", "gcloud auth login") ->
                "Run gcloud auth login on this machine, or set $KEY_FILE_VARIABLE to the path of a service account's key file."
            mentions("HTTPError 404", "BucketNotFoundException", "does not exist") -> "Check the name of the bucket."
            else -> "Run the build again when the cause is fixed, or set FSL_UPLOAD_MAPS=off to build without maps."
        }
    }

    companion object {
        /** `FSL_GCLOUD`, else the `gcloud` of the build's path, else that of the person's own shell. */
        fun find(environment: Map<String, String>): Gcloud {
            val named = environment[PATH_TO_GCLOUD].orEmpty()
            if (named.isNotEmpty()) {
                if (!File(named).canExecute()) {
                    throw GradleException("fsl: $PATH_TO_GCLOUD names ${withoutHomeFolder(named)}, which is not a program. Nothing was uploaded.")
                }
                return Gcloud(named, environment)
            }
            onThePath(environment)?.let { return Gcloud(it, environment) }
            for (flags in listOf(listOf("-l"), listOf("-i", "-l"))) {
                val shell = environmentOfAShell(flags, environment) ?: continue
                onThePath(shell)?.let { return Gcloud(it, shell) }
            }
            throw GradleException(
                "fsl: gcloud was not found, so the map was not uploaded. Install the Google Cloud CLI " +
                    "(https://cloud.google.com/sdk/docs/install), or set $PATH_TO_GCLOUD to the path of gcloud.",
            )
        }

        private fun onThePath(environment: Map<String, String>): String? {
            val path = environment["PATH"] ?: environment["Path"] ?: return null
            val name = if (isWindows) "gcloud.cmd" else "gcloud"
            return path.split(File.pathSeparatorChar).filter { it.isNotEmpty() }
                .map { File(it, name) }.firstOrNull { it.isFile && it.canExecute() }?.path
        }

        private fun environmentOfAShell(flags: List<String>, environment: Map<String, String>): Map<String, String>? {
            val shell = environment["SHELL"]?.takeIf { !isWindows && File(it).canExecute() } ?: return null
            val printed = File.createTempFile("fsl-environment", null)
            try {
                val command = listOf(shell) + flags + listOf("-c", "printf '\\001fsl-environment\\001'; /usr/bin/env -0")
                val builder = ProcessBuilder(command).redirectOutput(printed).redirectError(ProcessBuilder.Redirect.DISCARD)
                builder.environment().clear()
                builder.environment().putAll(environment)
                val process = builder.start()
                process.outputStream.close()
                if (!process.waitFor(SECONDS_A_LOGIN_SHELL_MAY_TAKE, TimeUnit.SECONDS)) {
                    process.destroyForcibly()
                    return null
                }
                if (process.exitValue() != 0) return null
                val pairs = printed.readText().substringAfterLast(ENVIRONMENT_FOLLOWS).split('\u0000')
                return pairs.filter { '=' in it }.associate { it.substringBefore('=') to it.substringAfter('=') }
            } finally {
                printed.delete()
            }
        }
    }
}

/** The key file that is named, with the variable that names it. A named path that is no file stops the build. */
private fun keyFile(environment: Map<String, String>): Pair<File, String>? {
    val deprecated = environment[DEPRECATED_KEY_FILE_VARIABLE].orEmpty()
    val variable = if (deprecated.isEmpty()) KEY_FILE_VARIABLE else DEPRECATED_KEY_FILE_VARIABLE
    val named = environment[variable].orEmpty()
    if (named.isEmpty()) return null
    if (variable == DEPRECATED_KEY_FILE_VARIABLE) {
        Logging.getLogger(Gcloud::class.java).warn("fsl: $DEPRECATED_KEY_FILE_VARIABLE is deprecated. Use $KEY_FILE_VARIABLE.")
    }
    val home = System.getProperty("user.home")
    val file = File(if (named == "~" || named.startsWith("~/")) home + named.drop(1) else named).absoluteFile
    if (!file.isFile) {
        throw GradleException(
            "fsl: $variable names ${withoutHomeFolder(file.path)}, which is not a file. Nothing was uploaded. " +
                "Fix the path, or unset $variable to sign in without a key file.",
        )
    }
    return file to variable
}

private fun withoutHomeFolder(text: String): String = text.replace(System.getProperty("user.home"), "~")
