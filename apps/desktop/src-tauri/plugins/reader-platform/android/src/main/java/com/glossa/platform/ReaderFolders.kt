package com.glossa.platform

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.CancellationSignal
import android.os.OperationCanceledException
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

internal val DEFAULT_READER_SCAN_FORMATS = listOf("epub", "pdf")

internal class ReaderFolders(context: Context, private val files: ReaderFiles) {
    private val resolver = context.contentResolver
    private val sources = context.getSharedPreferences("reader_scan_sources", Context.MODE_PRIVATE)
    private val index = ReaderFolderIndex(File(context.noBackupFilesDir, "reader-folder-index"))
    private val inFlight = ConcurrentHashMap<String, CancellationSignal>()
    private val automatic = ConcurrentHashMap<String, CancellationSignal>()
    @Volatile private var foreground = true
    @Volatile private var scanSnapshot: ScanSnapshot? = null

    private data class Folder(val id: String, val uri: Uri, val name: String, val formats: List<String>, val excluded: List<String>)
    private data class Directory(val id: String, val path: String, val depth: Int)
    private data class Entry(val id: String, val name: String, val directory: Boolean, val size: Long?, val modified: Long?)
    private data class Found(val entry: Entry, val extension: String, val version: ReaderFileVersion)
    private data class Traversal(val found: Map<String, Found>, val visited: Int, val ignored: Int, val limited: Boolean)
    private data class ScanSnapshot(
        val folder: Folder,
        val changesOnly: Boolean,
        val matches: List<Found>,
        val index: ReaderFolderIndex.Snapshot,
        val visited: Int,
        val ignored: Int,
        val limited: Boolean,
    )

    fun list(invoke: Invoke) {
        thread(name = "glossa-list-folders") { invoke.resolve(describeFolders()) }
    }

    private fun describeFolders(): JSObject = synchronized(this) {
        val result = JSArray()
        val grants = resolver.persistedUriPermissions.filter { it.isReadPermission }.map { it.uri }.toSet()
        folders().sortedBy { it.name }.forEach { result.put(describe(it, it.uri in grants)) }
        JSObject().apply { put("folders", result) }
    }

    fun refresh(invoke: Invoke) {
        thread(name = "glossa-check-folders") {
            for (folder in folders()) {
                if (!foreground) break
                if (!hasPermission(folder.uri)) continue
                val signal = CancellationSignal()
                if (inFlight.putIfAbsent(folder.id, signal) != null) continue
                automatic[folder.id] = signal
                try {
                    if (!foreground) signal.cancel()
                    val traversal = walk(folder, signal)
                    updateIndex(folder, traversal, signal)
                } catch (_: Exception) {
                    // An unavailable provider does not erase earlier discoveries.
                } finally {
                    automatic.remove(folder.id, signal)
                    inFlight.remove(folder.id, signal)
                }
            }
            invoke.resolve(describeFolders())
        }
    }

    fun onPause() {
        foreground = false
        automatic.values.forEach(CancellationSignal::cancel)
    }

    fun onResume() {
        foreground = true
    }

    fun add(invoke: Invoke, response: Intent, replaceId: String?) {
        val uri = response.data
        if (uri == null || uri.scheme != "content" || !DocumentsContract.isTreeUri(uri)) {
            invoke.reject("invalid_folder")
            return
        }
        thread(name = "glossa-authorize-folder") {
            try {
                val folder = synchronized(this) { remember(uri, replaceId) }
                invoke.resolve(describe(folder, true))
            } catch (_: SecurityException) {
                invoke.reject("folder_permission")
            } catch (_: Exception) {
                invoke.reject("folder_unavailable")
            }
        }
    }

    private fun remember(uri: Uri, replaceId: String?): Folder {
        val existing = folders()
        val sameUri = existing.firstOrNull { it.uri == uri }
        val previous = existing.firstOrNull { it.id == replaceId }
        if (replaceId != null && previous == null) throw IOException("Unknown source")
        if (sameUri == null && previous == null && existing.size >= MAX_FOLDERS) throw IOException("Too many sources")
        resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val id = previous?.id ?: sameUri?.id ?: UUID.randomUUID().toString()
        val prior = previous ?: sameUri
        val folder = Folder(id, uri, displayName(uri), prior?.formats ?: DEFAULT_READER_SCAN_FORMATS, prior?.excluded ?: emptyList())
        val edit = sources.edit().putString(id, encode(folder))
        if (sameUri != null && sameUri.id != id) {
            inFlight[sameUri.id]?.cancel()
            if (scanSnapshot?.folder?.id == sameUri.id) scanSnapshot = null
            index.delete(sameUri.id)
            edit.remove(sameUri.id)
        }
        edit.apply()
        if (previous != null && previous.uri != uri) {
            inFlight[previous.id]?.cancel()
            if (scanSnapshot?.folder?.id == previous.id) scanSnapshot = null
            index.delete(previous.id)
            release(previous.uri)
        }
        return folder
    }

    fun forget(invoke: Invoke, id: String) {
        synchronized(this) {
            inFlight[id]?.cancel()
            if (scanSnapshot?.folder?.id == id) scanSnapshot = null
            val folder = folder(id)
            if (folder != null) {
                sources.edit().remove(id).apply()
                index.delete(id)
                release(folder.uri)
            }
        }
        invoke.resolve()
    }

    fun cancel(invoke: Invoke, id: String) {
        inFlight[id]?.cancel()
        invoke.resolve()
    }

    fun scan(invoke: Invoke, id: String, offset: Int, formats: List<String>, excluded: List<String>, changesOnly: Boolean) {
        val folder = folder(id)
        if (folder == null || !hasPermission(folder.uri)) {
            invoke.resolve(status("permission"))
            return
        }
        val signal = CancellationSignal()
        if (inFlight.putIfAbsent(id, signal) != null) {
            invoke.resolve(status("busy"))
            return
        }
        val options = folder.copy(formats = formats, excluded = excluded)
        synchronized(this) {
            if (folder(id)?.uri != folder.uri) signal.cancel()
            else sources.edit().putString(id, encode(options)).apply()
        }
        thread(name = "glossa-scan-folder") {
            val result = try {
                scanPage(options, offset, changesOnly, signal)
            } catch (_: ProviderLoading) {
                status("busy")
            } catch (_: OperationCanceledException) {
                status("cancelled")
            } catch (_: SecurityException) {
                status("permission")
            } catch (_: Exception) {
                status("failed")
            } finally {
                inFlight.remove(id, signal)
            }
            invoke.resolve(result)
        }
    }

    private fun scanPage(folder: Folder, offset: Int, changesOnly: Boolean, signal: CancellationSignal): JSObject {
        // Keep the same sorted list for subsequent pages, even if the provider changes in the meantime.
        val snapshot = scanSnapshot?.takeIf { offset > 0 && it.folder == folder && it.changesOnly == changesOnly }
            ?: buildScanSnapshot(folder, changesOnly, signal)
        val start = offset.coerceAtMost(snapshot.matches.size)
        val end = (start + PAGE_SIZE).coerceAtMost(snapshot.matches.size)
        val results = snapshot.matches.subList(start, end).map { file ->
            val uri = DocumentsContract.buildDocumentUriUsingTree(folder.uri, file.entry.id)
            val version = snapshot.index.items[file.entry.id]?.version ?: file.version
            val receipt = ReaderFolderReceipt(folder.id, folder.uri.toString(), file.entry.id, version)
            ReaderFiles.PickedBook(uri, file.entry.name, file.extension, file.version.path, receipt, sizeBytes = file.entry.size)
        }
        signal.throwIfCanceled()
        return status("ok").apply {
            if (results.isNotEmpty()) put("selection", files.createBatch(results))
            if (end < snapshot.matches.size) put("nextOffset", end)
            put("visited", snapshot.visited)
            put("ignored", snapshot.ignored)
            put("limited", snapshot.limited)
        }
    }

    private fun buildScanSnapshot(folder: Folder, changesOnly: Boolean, signal: CancellationSignal): ScanSnapshot {
        val traversal = walk(folder, signal)
        val snapshot = updateIndex(folder, traversal, signal)
        val matches = traversal.found.values.asSequence()
            .filter { !changesOnly || snapshot.items[it.entry.id]?.pending == true }
            .sortedWith(
                compareByDescending<Found> { it.entry.size ?: -1L }
                    .thenBy { it.version.path }
                    .thenBy { it.entry.id },
            )
            .toList()
        val result = ScanSnapshot(folder, changesOnly, matches, snapshot, traversal.visited, traversal.ignored, traversal.limited)
        synchronized(this) {
            signal.throwIfCanceled()
            scanSnapshot = result.takeIf { matches.size > PAGE_SIZE }
        }
        return result
    }

    private fun updateIndex(
        folder: Folder, traversal: Traversal, signal: CancellationSignal,
    ): ReaderFolderIndex.Snapshot = synchronized(this) {
        signal.throwIfCanceled()
        if (folder(folder.id) != folder) throw OperationCanceledException()
        val policy = "${JSONArray(folder.formats)}:${JSONArray(folder.excluded.distinct().sorted())}"
        val previous = index.read(folder.id)
        val result = index.reconcile(previous, policy, traversal.found.mapValues { it.value.version }, !traversal.limited)
        if (previous != result && (previous == null || previous.policy == policy || !traversal.limited)) {
            index.write(folder.id, result)
        }
        result
    }

    fun acknowledge(receipts: Collection<ReaderFolderReceipt>) = synchronized(this) {
        for ((sourceId, imported) in receipts.groupBy { it.sourceId }) {
            val folder = folder(sourceId) ?: continue
            val snapshot = index.read(sourceId) ?: continue
            val items = snapshot.items.toMutableMap()
            for (receipt in imported) {
                val item = items[receipt.documentId] ?: continue
                if (folder.uri.toString() == receipt.sourceUri && item.pending && item.version == receipt.version) {
                    items[receipt.documentId] = item.copy(pending = false)
                }
            }
            if (snapshot.items != items) index.write(sourceId, snapshot.copy(items = items))
        }
    }

    private fun walk(folder: Folder, signal: CancellationSignal): Traversal {
        val rootId = DocumentsContract.getTreeDocumentId(folder.uri)
        val queue = ArrayDeque<Directory>()
        queue.add(Directory(rootId, "", 0))
        val directories = mutableSetOf(rootId)
        val found = linkedMapOf<String, Found>()
        val excluded = folder.excluded.toHashSet()
        val formats = folder.formats.toHashSet()
        var visited = 0
        var ignored = 0
        var limited = false

        scan@ while (queue.isNotEmpty()) {
            signal.throwIfCanceled()
            val directory = queue.removeFirst()
            val entries = children(folder.uri, directory.id, signal)
            if (entries.size > MAX_VISITED) limited = true
            for (entry in entries) {
                signal.throwIfCanceled()
                if (++visited > MAX_VISITED) {
                    limited = true
                    break@scan
                }
                val relativePath = listOf(directory.path, entry.name.replace('/', '_')).filter { it.isNotEmpty() }.joinToString("/")
                if (relativePath in excluded) {
                    ignored++
                    continue
                }
                if (entry.directory) {
                    if (directory.depth < MAX_DEPTH) {
                        if (directories.add(entry.id)) queue.add(Directory(entry.id, relativePath, directory.depth + 1))
                    } else {
                        limited = true
                    }
                    continue
                }
                val extension = files.supportedExtension(entry.name)
                if (extension == null || extension !in formats
                    || (entry.size ?: 0L) > MAX_READER_BOOK_BYTES
                ) {
                    ignored++
                    continue
                }
                found.putIfAbsent(entry.id, Found(entry, extension, ReaderFileVersion(relativePath, entry.size, entry.modified)))
            }
        }

        signal.throwIfCanceled()
        return Traversal(found, visited.coerceAtMost(MAX_VISITED), ignored, limited)
    }

    private fun children(tree: Uri, parent: String, signal: CancellationSignal): List<Entry> {
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val basic = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
        val columns = basic + arrayOf(Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)
        val entries = mutableListOf<Entry>()
        val cursor = (try {
            resolver.query(uri, columns, null, null, null, signal)
        } catch (_: IllegalArgumentException) {
            resolver.query(uri, basic, null, null, null, signal)
        }) ?: throw IOException("Cannot read source")
        cursor.use {
            // A cached child listing is not a complete snapshot, even if it has rows.
            val extras = it.extras
            if (extras.getBoolean(DocumentsContract.EXTRA_LOADING)) throw ProviderLoading()
            if (!extras.getCharSequence(DocumentsContract.EXTRA_ERROR).isNullOrEmpty()) {
                throw IOException("Cannot read source")
            }
            val sizeColumn = it.getColumnIndex(Document.COLUMN_SIZE)
            val modifiedColumn = it.getColumnIndex(Document.COLUMN_LAST_MODIFIED)
            while (entries.size <= MAX_VISITED && it.moveToNext()) {
                signal.throwIfCanceled()
                val id = it.getString(0) ?: continue
                val name = it.getString(1)?.takeIf(String::isNotBlank) ?: continue
                val size = if (sizeColumn < 0 || it.isNull(sizeColumn)) null else it.getLong(sizeColumn).takeIf { value -> value >= 0L }
                val modified = if (modifiedColumn < 0 || it.isNull(modifiedColumn)) null else it.getLong(modifiedColumn).takeIf { value -> value > 0L }
                entries.add(Entry(id, name, it.getString(2) == Document.MIME_TYPE_DIR, size, modified))
            }
        }
        return entries.sortedWith(compareBy(Entry::name, Entry::id))
    }

    private fun displayName(tree: Uri): String {
        val id = DocumentsContract.getTreeDocumentId(tree)
        val uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)
        val queried = runCatching {
            resolver.query(uri, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
        }.getOrNull()
        return queried?.takeIf(String::isNotBlank) ?: id.substringAfterLast('/').substringAfterLast(':').ifBlank { id }
    }

    private fun folder(id: String): Folder? = sources.getString(id, null)?.let { decode(id, it) }
    private fun folders(): List<Folder> = sources.all.mapNotNull { (id, value) -> (value as? String)?.let { decode(id, it) } }

    private fun decode(id: String, value: String): Folder? = runCatching {
        val json = JSONObject(value)
        val excluded = json.getJSONArray("excluded")
        val savedFormats = json.optJSONArray("formats")?.let { values -> List(values.length()) { values.getString(it) } }
        Folder(id, Uri.parse(json.getString("uri")), json.getString("name"), savedFormats ?: DEFAULT_READER_SCAN_FORMATS,
            List(excluded.length()) { excluded.getString(it) })
    }.getOrNull()

    private fun encode(folder: Folder): String = JSONObject().apply {
        put("uri", folder.uri.toString())
        put("name", folder.name)
        put("formats", JSONArray(folder.formats))
        put("excluded", JSONArray(folder.excluded))
    }.toString()

    private fun describe(folder: Folder, available: Boolean) = JSObject().apply {
        put("id", folder.id)
        put("name", folder.name)
        put("available", available)
        put("formats", JSONArray(folder.formats))
        put("excluded", JSONArray(folder.excluded))
        put("pending", if (available) index.read(folder.id)?.items?.values?.count { it.pending } ?: 0 else 0)
    }

    private fun hasPermission(uri: Uri): Boolean =
        resolver.persistedUriPermissions.any { it.isReadPermission && it.uri == uri }

    private fun release(uri: Uri) {
        runCatching { resolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }

    private fun status(value: String) = JSObject().apply { put("status", value) }

    private class ProviderLoading : IOException()

    private companion object {
        const val MAX_FOLDERS = 24
        const val MAX_VISITED = 25_000
        const val MAX_DEPTH = 24
        const val PAGE_SIZE = 100
    }
}
