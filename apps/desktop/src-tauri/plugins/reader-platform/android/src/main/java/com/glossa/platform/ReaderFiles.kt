package com.glossa.platform

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.io.File
import java.io.IOException
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

internal const val MAX_READER_BOOK_BYTES = 512L * 1024 * 1024

internal class ReaderFiles(private val context: Context) {
    internal data class PickedBook(
        val uri: Uri,
        val name: String,
        val extension: String?,
        val relativePath: String? = null,
        val receipt: ReaderFolderReceipt? = null,
        val sizeBytes: Long? = null,
    )

    private val root = File(context.cacheDir, "reader-import-staging")
    private val batches = ConcurrentHashMap<String, List<PickedBook>>()
    private val stagedReceipts = ConcurrentHashMap<String, Map<String, ReaderFolderReceipt>>()
    private val supported = setOf("epub", "pdf", "txt", "mobi", "azw", "azw3", "fb2", "fbz", "cbz", "md", "markdown", "html", "htm", "docx")

    fun preview(invoke: Invoke, response: Intent) {
        val uris = buildSet {
            response.data?.let(::add)
            response.clipData?.let { clip ->
                for (index in 0 until clip.itemCount) clip.getItemAt(index).uri?.let(::add)
            }
        }
        thread(name = "glossa-preview-books") {
            val files = uris.filter { it.scheme == "content" }.map { uri ->
                val name = displayName(uri)
                PickedBook(uri, name, supportedExtension(name))
            }
            if (files.isEmpty()) {
                invoke.resolve()
                return@thread
            }
            invoke.resolve(createBatch(files))
        }
    }

    fun supportedExtension(name: String): String? =
        name.substringAfterLast('.', "").lowercase(Locale.ROOT).takeIf(supported::contains)

    fun createBatch(files: List<PickedBook>): JSObject {
        val id = UUID.randomUUID().toString()
        batches[id] = files
        val entries = JSArray()
        files.forEach { entry ->
            entries.put(JSObject().apply {
                put("name", entry.name)
                put("supported", entry.extension != null)
                entry.relativePath?.let { put("relativePath", it) }
                entry.sizeBytes?.let { put("sizeBytes", it) }
            })
        }
        return JSObject().apply {
            put("id", id)
            put("files", entries)
        }
    }

    fun stage(invoke: Invoke, id: String, selectedIndexes: List<Int>?) {
        var selected: List<PickedBook>? = null
        batches.computeIfPresent(id) { _, entries ->
            if (selectedIndexes != null && (selectedIndexes.isEmpty() || selectedIndexes.any { it !in entries.indices })) {
                entries
            } else {
                selected = selectedIndexes?.map(entries::get) ?: entries
                null
            }
        }
        val entries = selected
        if (entries == null) {
            invoke.reject("invalid_batch")
            return
        }
        thread(name = "glossa-stage-books") {
            val batchDir = File(root, id)
            val paths = JSArray()
            val failures = JSArray()
            val receipts = mutableMapOf<String, ReaderFolderReceipt>()
            entries.forEachIndexed { index, entry ->
                if (entry.extension == null) {
                    failures.put(failure(entry.name, "unsupported"))
                    return@forEachIndexed
                }
                val folder = File(batchDir, index.toString())
                val output = File(folder, fileName(entry.name, entry.extension))
                try {
                    if (!folder.mkdirs()) throw IOException()
                    val source = context.contentResolver.openInputStream(entry.uri) ?: throw IOException()
                    source.use { input ->
                        output.outputStream().use { stream ->
                            val buffer = ByteArray(64 * 1024)
                            var length = 0L
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                length += read
                                if (length > MAX_READER_BOOK_BYTES) throw OversizedBook()
                                stream.write(buffer, 0, read)
                            }
                        }
                    }
                    paths.put(output.absolutePath)
                    entry.receipt?.let { receipts[output.absolutePath] = it }
                } catch (error: Exception) {
                    output.delete()
                    folder.delete()
                    failures.put(failure(entry.name, if (error is OversizedBook) "oversized" else "unreadable"))
                }
            }
            if (receipts.isNotEmpty()) stagedReceipts[id] = receipts
            invoke.resolve(JSObject().apply {
                put("paths", paths)
                put("failures", failures)
            })
        }
    }

    fun previewSource(invoke: Invoke, id: String, index: Int) {
        val book = batches[id]?.getOrNull(index)
        if (book?.receipt == null || (book.extension != "pdf" && book.extension != "epub")) {
            invoke.reject("invalid_preview")
            return
        }
        invoke.resolve(JSObject().apply {
            put("uri", book.uri.toString())
            put("format", book.extension)
        })
    }

    fun release(
        invoke: Invoke,
        id: String,
        completedPaths: List<String>,
        acknowledge: (Collection<ReaderFolderReceipt>) -> Unit,
    ) {
        if (runCatching { UUID.fromString(id).toString() }.getOrNull() != id) {
            invoke.reject("invalid_batch")
            return
        }
        batches.remove(id)
        val receipts = stagedReceipts.remove(id)
        thread(name = "glossa-release-books") {
            val result = runCatching {
                val completed = completedPaths.mapNotNull { receipts?.get(it) }
                if (completed.isNotEmpty()) acknowledge(completed)
            }
            File(root, id).deleteRecursively()
            if (result.isSuccess) invoke.resolve() else invoke.reject("folder_index_write_failed")
        }
    }

    private fun displayName(uri: Uri): String {
        return runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
        }.getOrNull()?.takeIf { it.isNotBlank() } ?: "document"
    }

    private fun fileName(displayName: String, extension: String): String {
        val stem = displayName.substringBeforeLast('.')
            .map { c -> if (c == '/' || c == '\\' || c.isISOControl()) '_' else c }
            .joinToString("").trim('.', ' ').take(68).ifBlank { "document" }
        return "$stem.$extension"
    }

    private fun failure(name: String, code: String) = JSObject().apply {
        put("name", name)
        put("code", code)
    }

    private class OversizedBook : IOException()
}
