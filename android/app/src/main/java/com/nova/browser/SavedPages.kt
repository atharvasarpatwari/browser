package com.nova.browser

import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/** A page saved for offline reading (its HTML is a file in [SavedPagesStore]'s folder). */
data class SavedPage(val id: String, val url: String, val title: String, val savedAt: Long, val bytes: Long)

/**
 * Saved pages: one self-contained HTML file per page (built by the engine, see saved-pages.ts),
 * listed newest first in index.json. Files, not the WebView's localStorage: a page with its
 * images inlined can be several MB.
 */
class SavedPagesStore(private val dir: File) {
    private val index = File(dir, "index.json")

    @Synchronized
    fun list(): List<SavedPage> = runCatching {
        val arr = JSONArray(index.readText())
        (0 until arr.length()).map { i ->
            val o = arr.getJSONObject(i)
            SavedPage(o.getString("id"), o.getString("url"), o.optString("title"), o.optLong("savedAt"), o.optLong("bytes"))
        }
    }.getOrDefault(emptyList())

    @Synchronized
    fun add(url: String, title: String, html: String): SavedPage {
        dir.mkdirs()
        val bytes = html.toByteArray(Charsets.UTF_8)
        val page = SavedPage(UUID.randomUUID().toString(), url, title.ifBlank { url }, System.currentTimeMillis(), bytes.size.toLong())
        File(dir, "${page.id}.html").writeBytes(bytes)
        write(listOf(page) + list())
        return page
    }

    @Synchronized
    fun get(id: String): SavedPage? = if (validId(id)) list().firstOrNull { it.id == id } else null

    @Synchronized
    fun readHtml(id: String): String? = if (validId(id)) File(dir, "$id.html").takeIf { it.isFile }?.readText() else null

    @Synchronized
    fun remove(id: String) {
        if (!validId(id)) return
        File(dir, "$id.html").delete()
        write(list().filterNot { it.id == id })
    }

    @Synchronized
    fun clear() {
        dir.listFiles()?.forEach { it.delete() }
    }

    private fun write(pages: List<SavedPage>) {
        val arr = JSONArray()
        pages.forEach { p ->
            arr.put(JSONObject().put("id", p.id).put("url", p.url).put("title", p.title).put("savedAt", p.savedAt).put("bytes", p.bytes))
        }
        index.writeText(arr.toString())
    }

    companion object {
        /** Ids come from page-side JS: only our own UUIDs name a file (no paths). */
        fun validId(id: String) = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").matches(id)
    }
}

/**
 * window.NovaSavedPages for the engine (android-native-bridge.ts): it hands over a saved page
 * (onPageSaved) or the reason it couldn't (onPageSaveFailed), and reads one back for nova://saved.
 * Called on a WebView thread: files are written there, [onChange] runs on the main thread.
 */
class NovaSavedPagesBridge(
    private val store: SavedPagesStore,
    private val onChange: (saved: SavedPage?, error: String?) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun onPageSaved(json: String) {
        val page = runCatching {
            val o = JSONObject(json)
            store.add(o.getString("url"), o.optString("title"), o.getString("html"))
        }.onFailure { Log.e(TAG, "Failed to save page", it) }.getOrNull()
        main.post { onChange(page, if (page == null) "Couldn't save the page" else null) }
    }

    @JavascriptInterface
    fun onPageSaveFailed(reason: String) {
        main.post { onChange(null, reason) }
    }

    @JavascriptInterface
    fun read(id: String): String {
        val page = store.get(id) ?: return ""
        val html = store.readHtml(id) ?: return ""
        return JSONObject().put("url", page.url).put("title", page.title).put("html", html).toString()
    }

    private companion object {
        const val TAG = "NovaSavedPages"
    }
}
