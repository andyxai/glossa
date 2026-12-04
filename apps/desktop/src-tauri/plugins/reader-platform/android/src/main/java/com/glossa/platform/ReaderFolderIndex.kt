package com.glossa.platform

import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal data class ReaderFileVersion(val path: String, val size: Long?, val modified: Long?)

internal data class ReaderFolderReceipt(
    val sourceId: String,
    val sourceUri: String,
    val documentId: String,
    val version: ReaderFileVersion,
)

internal class ReaderFolderIndex(private val directory: File) {
    data class Item(val version: ReaderFileVersion, val pending: Boolean)
    data class Snapshot(val policy: String, val items: Map<String, Item>)

    fun reconcile(
        previous: Snapshot?,
        policy: String,
        found: Map<String, ReaderFileVersion>,
        complete: Boolean,
    ): Snapshot {
        val samePolicy = previous?.policy == policy
        val comparable = samePolicy && previous != null
        // An incomplete traversal cannot tell us whether an unseen document was removed.
        val next = if (complete || !samePolicy) mutableMapOf()
            else previous?.items.orEmpty().toMutableMap()
        for ((id, version) in found) {
            val before = previous?.items?.get(id)
            val known = ReaderFileVersion(
                version.path,
                version.size ?: before?.version?.size,
                version.modified ?: before?.version?.modified,
            )
            val changed = before != null && (
                known.path != before.version.path
                    || before.version.size != null && known.size != before.version.size
                    || before.version.modified != null && known.modified != before.version.modified
            )
            next[id] = Item(known, before?.pending == true || comparable && (before == null || changed))
        }
        return Snapshot(policy, next)
    }

    fun read(sourceId: String): Snapshot? = runCatching {
        val root = JSONObject(file(sourceId).readFully().toString(Charsets.UTF_8))
        val rows = root.getJSONArray("files")
        val items = buildMap {
            for (i in 0 until rows.length()) {
                val row = rows.getJSONArray(i)
                val version = ReaderFileVersion(
                    row.getString(1),
                    if (row.isNull(2)) null else row.getLong(2),
                    if (row.isNull(3)) null else row.getLong(3),
                )
                put(row.getString(0), Item(version, row.getBoolean(4)))
            }
        }
        Snapshot(root.getString("policy"), items)
    }.getOrNull()

    fun write(sourceId: String, snapshot: Snapshot) {
        directory.mkdirs()
        val rows = JSONArray()
        for ((id, item) in snapshot.items) {
            val version = item.version
            rows.put(JSONArray().put(id).put(version.path).put(version.size ?: JSONObject.NULL)
                .put(version.modified ?: JSONObject.NULL).put(item.pending))
        }
        val data = JSONObject().put("policy", snapshot.policy).put("files", rows)
        val entry = file(sourceId)
        val output = entry.startWrite()
        try {
            output.write(data.toString().toByteArray(Charsets.UTF_8))
            entry.finishWrite(output)
        } catch (error: Exception) {
            entry.failWrite(output)
            throw error
        }
    }

    fun delete(sourceId: String) = file(sourceId).delete()

    private fun file(sourceId: String) = AtomicFile(File(directory, "$sourceId.json"))
}
