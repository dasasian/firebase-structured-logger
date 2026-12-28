package com.dasasian.fsl

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** The files of one folder of fsl's. */
internal interface Folder {
    fun files(): List<FileOfFolder>

    /** Replaces the file as a whole, so that a run that dies leaves the old one or the new one. */
    @Throws(IOException::class)
    fun write(name: String, bytes: ByteArray)

    @Throws(IOException::class)
    fun read(name: String): ByteArray

    fun delete(name: String)

    @Throws(IOException::class)
    fun rename(name: String, newName: String)
}

internal class FileOfFolder(val name: String, val bytes: Long)

internal class DiskFolder(private val folder: File) : Folder {
    override fun files(): List<FileOfFolder> = folder.listFiles().orEmpty().map { FileOfFolder(it.name, it.length()) }

    override fun write(name: String, bytes: ByteArray) {
        folder.mkdirs()
        val half = File(folder, "$name.tmp")
        try {
            half.writeBytes(bytes)
            rename(half.name, name)
        } finally {
            half.delete()
        }
    }

    override fun read(name: String): ByteArray = File(folder, name).readBytes()

    override fun delete(name: String) {
        File(folder, name).delete()
    }

    override fun rename(name: String, newName: String) {
        if (!File(folder, name).renameTo(File(folder, newName))) throw IOException("A file could not be renamed")
    }
}

internal fun singleThread(name: String): ThreadPoolExecutor =
    ThreadPoolExecutor(1, 1, 5, TimeUnit.SECONDS, LinkedBlockingQueue()) { work ->
        Thread(work, name).apply { isDaemon = true }
    }.apply { allowCoreThreadTimeOut(true) }

/** Writes, reads and deletes the attachments of waiting entries on a thread of its own, in order. */
internal class AttachmentFiles(private val folder: Folder) {
    private val queue = singleThread("fsl-attachments")

    fun writeLater(attachments: Map<String, ByteArray>, name: String) {
        queue.execute {
            try {
                folder.write(name, encode(attachments))
            } catch (failure: IOException) {
                Diagnostics.error("Attachments could not be saved: ${ErrorDescribing.errorType(failure)}")
            }
        }
    }

    fun read(name: String): Map<String, ByteArray> =
        queue.submit<Map<String, ByteArray>> { runCatching { decode(folder.read(name)) }.getOrDefault(emptyMap()) }.get()

    fun deleteLater(name: String) {
        queue.execute { folder.delete(name) }
    }

    fun waitUntilDone() {
        queue.submit {}.get()
    }

    private fun encode(attachments: Map<String, ByteArray>): ByteArray {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use { output ->
            output.writeInt(attachments.size)
            for ((name, data) in attachments) {
                output.writeUTF(name)
                output.writeInt(data.size)
                output.write(data)
            }
        }
        return bytes.toByteArray()
    }

    private fun decode(bytes: ByteArray): Map<String, ByteArray> = DataInputStream(ByteArrayInputStream(bytes)).use { input ->
        val result = LinkedHashMap<String, ByteArray>()
        repeat(input.readInt()) {
            val name = input.readUTF()
            val size = input.readInt()
            require(size in 0..input.available())
            result[name] = ByteArray(size).also(input::readFully)
        }
        result
    }
}
