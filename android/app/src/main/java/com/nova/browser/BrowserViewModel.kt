package com.nova.browser

import android.Manifest
import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebView
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.lifecycle.AndroidViewModel
import com.nova.browser.model.Bookmark
import com.nova.browser.model.DownloadItem
import com.nova.browser.model.DownloadState
import com.nova.browser.model.HistoryEntry
import com.nova.browser.model.PageError
import com.nova.browser.model.Tab
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * A long-press context-menu target resolved by the engine's layout hit-test
 * (see resolveContextTarget() in browser-window.ts) and pushed via
 * NovaStateBridge.onContextMenuRequested.
 */
data class ContextMenuTarget(
    val x: Int,
    val y: Int,
    val pageUrl: String,
    val pageTitle: String,
    val linkUrl: String?,
    val linkText: String?,
    val imageUrl: String?,
    val imageAlt: String?
)

/**
 * Reflects the engine's tab/navigation/bookmark/history state (pushed via
 * NovaStateBridge from window.novaNative — see android-native-bridge.ts /
 * browser-window.ts) and dispatches user actions back into the engine
 * through window.novaNative.*, called via WebView.evaluateJavascript().
 *
 * This ViewModel owns none of that state itself — the engine's
 * NavigationController/TabManager/BookmarkService/HistoryService are the
 * single source of truth, shared with desktop. This is a thin, one-way-
 * mirrored read model plus an action-dispatch surface. Bookmark/history
 * mutations are fire-and-forget: the resulting change arrives back through
 * the next onBookmarksChanged/onHistoryChanged push, same pattern tabs use.
 *
 * Downloads are the one exception: they are OWNED natively (NativeDownloader
 * fetches and persists the real bytes into app storage) — the engine only
 * triggers them via onDownloadRequested.
 */
class BrowserViewModel(application: Application) : AndroidViewModel(application) {

    /** Cookies for all native HTTP (HttpURLConnection reads CookieHandler.getDefault()) and document.cookie; see NovaCookieHandler. */
    internal val cookies = NovaCookieHandler(NativeCookieJar(java.io.File(application.filesDir, "nova-cookies.json")))
        .also { java.net.CookieHandler.setDefault(it) }

    val tabs = mutableStateListOf<Tab>()
    var activeTabId = mutableStateOf<String?>(null)
        private set
    var addressBarText = mutableStateOf("")
        private set
    var canGoBack = mutableStateOf(false)
        private set
    var canGoForward = mutableStateOf(false)
        private set

    val bookmarks = mutableStateListOf<Bookmark>()
    val history = mutableStateListOf<HistoryEntry>()

    /** New-tab/home URL resolved from the engine's `homePage` setting (see getHomeUrl() in browser-window.ts). */
    var homeUrl = mutableStateOf("about:blank")
        private set

    /** Default search URL template with a `%s` placeholder (see getSearchTemplate() in browser-window.ts). */
    var searchTemplate = mutableStateOf("https://www.google.com/search?q=%s")
        private set

    /** Mirrors the engine's incognito (private browsing) session toggle. */
    var incognito = mutableStateOf(false)
        private set

    /** The current page is an article: the reader-mode control can be shown. */
    var readerAvailable = mutableStateOf(false)
        private set

    /** Reader mode is currently rendering the article view. */
    var readerActive = mutableStateOf(false)
        private set

    // ── Context menu (long-press, engine-resolved target) ────────────────────

    /** Non-null while a context menu is showing; dismissed via dismissContextMenu(). */
    var contextMenu = mutableStateOf<ContextMenuTarget?>(null)
        private set

    /** Parses a JS bridge payload: {x, y, pageUrl, pageTitle, linkUrl?, linkText?, imageUrl?, imageAlt?}. */
    fun onContextMenuRequested(json: String) {
        try {
            val obj = JSONObject(json)
            contextMenu.value = ContextMenuTarget(
                x = obj.optInt("x", 0),
                y = obj.optInt("y", 0),
                pageUrl = obj.optString("pageUrl", ""),
                pageTitle = obj.optString("pageTitle", ""),
                linkUrl = if (obj.isNull("linkUrl")) null else obj.optString("linkUrl"),
                linkText = if (obj.isNull("linkText")) null else obj.optString("linkText"),
                imageUrl = if (obj.isNull("imageUrl")) null else obj.optString("imageUrl"),
                imageAlt = if (obj.isNull("imageAlt")) null else obj.optString("imageAlt")
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to parse context menu request", e)
        }
    }

    fun dismissContextMenu() {
        contextMenu.value = null
    }

    fun copyToClipboard(label: String, text: String) {
        val cm = getApplication<Application>().getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText(label, text))
    }

    fun shareUrl(title: String, url: String) {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, title)
            putExtra(Intent.EXTRA_TEXT, url)
        }
        runCatching {
            getApplication<Application>().startActivity(
                Intent.createChooser(intent, "Share link").apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            )
        }.onFailure { Log.e(TAG, "Failed to share url", it) }
    }

    // ── File chooser (WebChromeClient.onShowFileChooser) ─────────────────────

    private val pendingFileChooser = mutableStateOf<ValueCallback<Array<Uri>>?>(null)
    var isFileChooserPending = mutableStateOf(false)
        private set

    /** Stores the WebView's file-chooser callback and signals the UI to open the document picker. */
    fun openFileChooser(callback: ValueCallback<Array<Uri>>) {
        pendingFileChooser.value = callback
        isFileChooserPending.value = true
    }

    /** Resolves the pending file chooser with the picked URI (or null on cancel). */
    fun onFileChosen(uri: Uri?) {
        val callback = pendingFileChooser.value
        pendingFileChooser.value = null
        isFileChooserPending.value = false
        callback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
    }

    // ── Web permissions (WebChromeClient.onPermissionRequest) ────────────────

    /** A page's pending ask for Android runtime permissions, launched by BrowserScreen. */
    class PermissionAsk(val permissions: Array<String>, val onResult: (Map<String, Boolean>) -> Unit)

    /** Non-null while a page's camera/mic/location request awaits a runtime-permission grant. */
    var permissionAsk = mutableStateOf<PermissionAsk?>(null)
        private set

    private fun ask(next: PermissionAsk) {
        permissionAsk.value?.onResult?.invoke(emptyMap()) // a superseded ask resolves as denied, never hangs
        permissionAsk.value = next
    }

    /** Camera/mic requests (WebChromeClient.onPermissionRequest). */
    fun onPermissionRequested(request: PermissionRequest) {
        val needed = request.resources.mapNotNull { WEB_RESOURCE_PERMISSIONS[it] }.distinct()
        if (needed.isEmpty()) {
            request.grant(request.resources) // MIDI sync, protected media: no runtime grant exists
            return
        }
        ask(PermissionAsk(needed.toTypedArray()) { result ->
            val ok = grantableResources(request.resources, result)
            if (ok.isEmpty()) request.deny() else request.grant(ok)
        })
    }

    /** Geolocation (WebChromeClient.onGeolocationPermissionsShowPrompt). */
    fun onGeolocationRequested(origin: String, callback: GeolocationPermissions.Callback) {
        val perms = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        ask(PermissionAsk(perms) { result -> callback.invoke(origin, result.values.any { it }, false) })
    }

    fun resolvePermissionAsk(result: Map<String, Boolean>) {
        val pending = permissionAsk.value ?: return
        permissionAsk.value = null
        pending.onResult(result)
    }

    // ── Downloads (natively owned, see NativeDownloader) ─────────────────────

    val downloads = mutableStateListOf<DownloadItem>()

    private val downloader = NativeDownloader(
        context = application,
        onItemChanged = { upsertDownload(it) },
        onItemRemoved = { id -> downloads.removeAll { it.id == id } }
    )

    init { downloader.restoreCompleted() } // finished downloads survive a restart

    /** Shared with NovaFetchBridge so attachment responses can hand off to the native downloader. */
    internal val nativeDownloader: NativeDownloader get() = downloader

    private fun upsertDownload(item: DownloadItem) {
        val idx = downloads.indexOfFirst { it.id == item.id }
        if (idx >= 0) downloads[idx] = item else downloads.add(item)
    }

    /** Starts a download with explicit metadata (engine bridge / DownloadListener path). */
    fun startDownload(url: String, filename: String?, mimeType: String?, referrer: String?) {
        downloader.start(url, filename, mimeType, referrer)
    }

    /** Parses a JS bridge payload: {url, filename?, mimeType?, referrer?}. */
    fun startDownloadFromBridge(json: String) {
        try {
            val obj = JSONObject(json)
            val url = obj.optString("url")
            if (url.isEmpty()) return
            val filename = if (obj.isNull("filename")) null else obj.optString("filename")
            val mimeType = if (obj.isNull("mimeType")) null else obj.optString("mimeType")
            val referrer = if (obj.isNull("referrer")) null else obj.optString("referrer")
            startDownload(url, filename, mimeType, referrer)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to parse bridge download request", e)
        }
    }

    /** Starts a download from a WebView DownloadListener (content-disposition string). */
    fun startDownloadFromDisposition(url: String, contentDisposition: String?, mimeType: String?) {
        val filename = parseDispositionFilename(contentDisposition)
        downloader.start(url, filename, mimeType, null)
    }

    /** Downloads an image through the native downloader (context-menu "save image"). */
    fun saveImage(url: String, alt: String?) {
        val ext = url.substringAfterLast('.', "").substringBefore('/')
            .takeIf { it.length in 2..5 && it.all(Char::isLetterOrDigit) }?.let { ".$it" } ?: ".jpg"
        val name = alt?.replace(Regex("[^A-Za-z0-9._-]+"), "-")?.trim('-')?.take(60)
            ?.takeIf { it.isNotBlank() } ?: "image"
        startDownload(url, name + ext, "image/*", null)
    }

    fun pauseDownload(id: String) = downloader.pause(id)
    fun resumeDownload(id: String) = downloader.resume(id)
    fun cancelDownload(id: String) = downloader.cancel(id)
    fun removeDownload(id: String) = downloader.remove(id)
    fun clearCompletedDownloads() = downloader.clearCompleted()

    /** Opens a completed download through a content provider (FileProvider + ACTION_VIEW). */
    fun openDownload(id: String) {
        val item = downloads.firstOrNull { it.id == id && it.state == DownloadState.COMPLETED } ?: return
        val file = File(item.path)
        if (!file.exists()) return
        val uri = fileProviderUri(file)
        val mime = item.mimeType.ifEmpty { NativeDownloader.mimeTypeFor(item.filename) }
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { getApplication<Application>().startActivity(intent) }
            .onFailure { Log.e(TAG, "No app to open ${item.filename}", it) }
    }

    /** Shares a completed download via ACTION_SEND. */
    fun shareDownload(id: String) {
        val item = downloads.firstOrNull { it.id == id && it.state == DownloadState.COMPLETED } ?: return
        val file = File(item.path)
        if (!file.exists()) return
        val uri = fileProviderUri(file)
        val mime = item.mimeType.ifEmpty { NativeDownloader.mimeTypeFor(item.filename) }
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        runCatching {
            getApplication<Application>().startActivity(Intent.createChooser(intent, "Share ${item.filename}").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
        }.onFailure { Log.e(TAG, "Failed to share ${item.filename}", it) }
    }

    private fun fileProviderUri(file: File): Uri =
        androidx.core.content.FileProvider.getUriForFile(
            getApplication(),
            "${getApplication<Application>().packageName}${NativeDownloader.PROVIDER_AUTHORITY_SUFFIX}",
            file
        )

    private fun parseDispositionFilename(disposition: String?): String? {
        if (disposition.isNullOrEmpty()) return null
        val star = Regex("filename\\*\\s*=(?:UTF-8|utf-8)''([^;]*)").find(disposition)
        if (star != null) {
            return try {
                java.net.URLDecoder.decode(star.groupValues[1].trim().trim('"'), "UTF-8")
            } catch (_: Exception) {
                null
            }
        }
        val plain = Regex("filename\\s*=\\s*\"?([^\";]+)\"?").find(disposition)
        return plain?.groupValues?.get(1)?.trim()
    }

    /** Set by EngineWebView right after it creates the engine WebView. */
    private var webView: WebView? = null

    /** Bumped when the renderer dies; BrowserScreen keys EngineWebView on it to build a fresh one. */
    var engineGeneration = mutableStateOf(0)
        private set

    fun attachWebView(webView: WebView) {
        this.webView = webView
    }

    /**
     * WebView's renderer process crashed or was killed for memory. The dead WebView
     * must be destroyed and never touched again; a new one reboots the engine.
     */
    fun onRendererGone() {
        releaseWebView()
        engineGeneration.value++
    }

    /**
     * Called from MainActivity.onDestroy(). Detaches the WebView from its parent
     * BEFORE destroy() — WebView.destroy() on an attached view throws
     * IllegalStateException. Clearing the reference first makes a second call a
     * no-op, so the same instance is never destroyed twice.
     */
    fun releaseWebView() {
        compatView?.let { cv ->
            compatView = null
            runCatching { (cv.parent as? android.view.ViewGroup)?.removeView(cv) }
            runCatching { cv.destroy() }
            compatGeneration.value++ // a renderer crash takes both WebViews; a fresh one reloads the page
        }
        val view = webView ?: return
        webView = null
        engineReady = false // a new WebView must boot the engine again before links can open
        try {
            (view.parent as? android.view.ViewGroup)?.removeView(view)
        } catch (_: Exception) {
            // Parent may already be detached (e.g. Compose disposed the AndroidView).
        }
        try {
            view.destroy()
        } catch (_: Exception) {
            // destroy() may race a Compose teardown; nothing else to release.
        }
    }

    /** Pauses the engine WebView (JS timers, video) when the app leaves the foreground. */
    fun pause() {
        webView?.onPause()
        compatView?.onPause()
        runCatching { android.webkit.CookieManager.getInstance().flush() } // keep compatibility-mode sign-ins
        cookies.flush() // persist login cookies before the process can be killed
    }

    /** Resumes the engine WebView when the app returns to the foreground. */
    fun resume() {
        webView?.onResume()
        compatView?.onResume()
    }

    /**
     * Low-memory hint: releases the WebView's in-memory caches. freeMemory()
     * is deprecated (API 29+) but is the only WebView API for this hint; it is
     * intentionally retained for older minSdk-26 devices.
     */
    @Suppress("DEPRECATION")
    fun trimMemory() {
        webView?.freeMemory()
        compatView?.freeMemory()
    }

    val activeTab: Tab?
        get() = tabs.firstOrNull { it.id == activeTabId.value }

    /**
     * Parses a ChromeStateSnapshot JSON payload (see browser-window.ts) and
     * replaces the local tab list wholesale. Called on the main thread by
     * NovaStateBridge.
     */
    fun applySnapshot(json: String) {
        val obj = JSONObject(json)
        val tabsArr: JSONArray = obj.optJSONArray("tabs") ?: JSONArray()
        val parsed = (0 until tabsArr.length()).map { i ->
            val t = tabsArr.getJSONObject(i)
            Tab(
                id = t.getString("id"),
                url = t.getString("url"),
                title = t.getString("title"),
                active = t.getBoolean("active"),
                pinned = t.getBoolean("pinned"),
                loading = t.optBoolean("loading", false),
                error = parsePageError(t),
                adsBlocked = t.optJSONObject("blocked")?.optInt("ads", 0) ?: 0,
                trackersBlocked = t.optJSONObject("blocked")?.optInt("trackers", 0) ?: 0,
                needsCompat = t.optBoolean("needsCompat", false),
            )
        }
        tabs.clear()
        tabs.addAll(parsed)
        val openIds = parsed.map { it.id }.toSet()
        compatBlocked.keys.filter { it !in openIds }.forEach { compatBlocked.remove(it) } // closed tabs
        activeTabId.value = if (obj.isNull("activeTabId")) null else obj.optString("activeTabId")
        addressBarText.value = obj.optString("addressValue", addressBarText.value)
        canGoBack.value = obj.optBoolean("canGoBack", false)
        canGoForward.value = obj.optBoolean("canGoForward", false)
        homeUrl.value = obj.optString("homeUrl", "about:blank")
        searchTemplate.value = obj.optString("searchTemplate", "https://www.google.com/search?q=%s")
        incognito.value = obj.optBoolean("incognito", false)
        cookies.incognito = incognito.value
        readerAvailable.value = obj.optBoolean("readerModeAvailable", false)
        readerActive.value = obj.optBoolean("readerModeActive", false)

        engineReady = true
        pendingExternalUrl?.let { pendingExternalUrl = null; openInNewTab(it) }

        val active = activeTab
        // The typed address stays on screen with a progress bar until the engine reports the load.
        if (navigatingTo.value != null) {
            snapshotsSinceNavigate++
            if (active == null || active.loading || active.error != null || active.url == navigatingTo.value || snapshotsSinceNavigate > 3) {
                navigatingTo.value = null
            }
        }
        // A compatibility page whose tab was closed goes with it.
        compat.value?.let { c -> if (c.tabId != null && tabs.none { it.id == c.tabId }) closeCompat() }
        // An engine page that reached a compatibility site (a link, a redirect, an outside link to
        // Gmail) switches over. The engine only stops loading the page it can't run: stepping it
        // back here moved the tab to another tab's page, because the engine keeps one back/forward
        // history for the whole window (an outside Gmail link opened as "www.gmai").
        if (active != null && !incognito.value && !compatActive && (needsCompat(active.url) || active.needsCompat) && (active.id to active.url) !in leftCompat) {
            openCompat(active.url)
            callEngine("window.novaNative && window.novaNative.stop();")
        }
    }

    /** Tab+address pairs whose compatibility page the user backed out of: not reopened automatically. */
    private val leftCompat = mutableSetOf<Pair<String, String>>()

    /** Parses the full bookmark list pushed from listBookmarksExternal() (browser-window.ts). */
    fun applyBookmarksSnapshot(json: String) {
        val arr = JSONArray(json)
        val parsed = (0 until arr.length()).map { i ->
            val b = arr.getJSONObject(i)
            Bookmark(id = b.getString("id"), title = b.getString("title"), url = b.getString("url"))
        }
        bookmarks.clear()
        bookmarks.addAll(parsed)
    }

    /** Parses the full recent-history list pushed from listHistoryExternal() (browser-window.ts). */
    fun applyHistorySnapshot(json: String) {
        val arr = JSONArray(json)
        val parsed = (0 until arr.length()).map { i ->
            val h = arr.getJSONObject(i)
            HistoryEntry(
                id = h.getString("id"),
                title = h.getString("title"),
                url = h.getString("url"),
                visitedAt = h.optLong("visitedAt", System.currentTimeMillis())
            )
        }
        history.clear()
        history.addAll(parsed)
        importLegacyCookies()
    }

    /**
     * One-time move of v1.6 logins out of the WebView cookie store, which v1.7 no longer
     * uses. That store can't be enumerated, so the origins come from history.
     */
    private fun importLegacyCookies() {
        val prefs = getApplication<Application>().getSharedPreferences("nova", android.content.Context.MODE_PRIVATE)
        if (history.isEmpty() || prefs.getBoolean("legacyCookiesImported", false)) return
        val webkit = runCatching { android.webkit.CookieManager.getInstance() }.getOrNull() ?: return
        history.mapNotNull { runCatching { java.net.URI(it.url) }.getOrNull() }
            .filter { (it.scheme == "http" || it.scheme == "https") && it.host != null }
            .map { java.net.URI(it.scheme, it.host, "/", null) }
            .distinct()
            .forEach { origin -> webkit.getCookie(origin.toString())?.let { cookies.importLegacy(origin, it) } }
        cookies.flush()
        prefs.edit().putBoolean("legacyCookiesImported", true).apply()
    }

    /** Parses the optional per-tab `error` object {code, description, url} pushed in ChromeStateSnapshot. */
    private fun parsePageError(tab: JSONObject): PageError? {
        if (tab.isNull("error")) return null
        return try {
            val e = tab.getJSONObject("error")
            PageError(
                code = e.optString("code"),
                description = e.optString("description"),
                url = e.optString("url")
            )
        } catch (ex: Exception) {
            Log.e(TAG, "Failed to parse tab error", ex)
            null
        }
    }

    private fun callEngine(expr: String) {
        webView?.post {
            webView?.evaluateJavascript(expr, null)
        }
    }

    private fun jsString(s: String): String = JSONObject.quote(s)

    /** Like callEngine, but hands the expression's (string) result to [onResult] on the main thread. */
    private fun callEngineForString(expr: String, onResult: (String?) -> Unit) {
        val view = webView ?: return onResult(null)
        view.post {
            view.evaluateJavascript(expr) { raw ->
                // evaluateJavascript returns the value JSON-encoded: a JS string arrives quoted.
                onResult(runCatching { org.json.JSONTokener(raw).nextValue() as? String }.getOrNull())
            }
        }
    }

    // ── Find in page (engine FindInPage via novaNative.find*) ────────────────

    data class FindState(val query: String, val total: Int, val index: Int)

    /** Non-null while the find bar is open. */
    var findState = mutableStateOf<FindState?>(null)
        private set

    fun openFind() {
        if (findState.value == null) findState.value = FindState("", 0, -1)
    }

    fun find(query: String) {
        findState.value = FindState(query, findState.value?.total ?: 0, findState.value?.index ?: -1)
        // A compatibility page is searched by the system WebView (its result arrives through the
        // find listener CompatWebView installs, see onCompatFindResult).
        if (compatActive) { compatView?.findAllAsync(query); return }
        callEngineForString("window.novaNative && window.novaNative.find(${jsString(query)})") { applyFindResult(it) }
    }

    fun findNext() {
        if (compatActive) { compatView?.findNext(true); return }
        callEngineForString("window.novaNative && window.novaNative.findNext()") { applyFindResult(it) }
    }

    fun findPrevious() {
        if (compatActive) { compatView?.findNext(false); return }
        callEngineForString("window.novaNative && window.novaNative.findPrevious()") { applyFindResult(it) }
    }

    fun closeFind() {
        findState.value = null
        compatView?.clearMatches()
        callEngine("window.novaNative && window.novaNative.clearFind();")
    }

    /** WebView.FindListener result for a compatibility page. */
    fun onCompatFindResult(activeMatchOrdinal: Int, numberOfMatches: Int) {
        val current = findState.value ?: return
        findState.value = current.copy(total = numberOfMatches, index = if (numberOfMatches == 0) -1 else activeMatchOrdinal)
    }

    private fun applyFindResult(json: String?) {
        val current = findState.value ?: return
        val obj = runCatching { JSONObject(json ?: return) }.getOrNull() ?: return
        findState.value = current.copy(total = obj.optInt("total", 0), index = obj.optInt("index", -1))
    }

    fun navigate(url: String) {
        val resolved = resolveInput(url)
        if (resolved.isEmpty()) return
        // Gmail and Google's other signed-in apps need a full JavaScript engine: they open in
        // compatibility mode (the system WebView) in this tab. Incognito stays in Nova's engine,
        // whose cookie jar keeps private sessions apart; the system WebView's cookies are shared.
        if (!incognito.value && needsCompat(resolved)) {
            openCompat(resolved)
            return
        }
        if (compatActive) closeCompat()
        addressBarText.value = resolved
        // Shown at once (address and progress bar): the engine's own state push comes later, and
        // until it did, pressing Go looked like nothing happened.
        navigatingTo.value = resolved
        snapshotsSinceNavigate = 0
        // A host typed without a scheme: the engine tries https and falls back to http (HTTPS-first).
        callEngine("window.novaNative && window.novaNative.navigate(${jsString(UrlInputResolver.engineAddress(url, resolved))});")
    }

    /** The address being opened, shown in the bar with a progress bar until the engine reports it. */
    var navigatingTo = mutableStateOf<String?>(null)
        private set
    private var snapshotsSinceNavigate = 0

    /** Back is possible in the compatibility page, out of it (to the engine page below), or in the engine. */
    val backEnabled: Boolean get() = compatActive || canGoBack.value

    fun goBack() {
        if (compatActive) {
            val view = compatView
            if (compat.value?.canGoBack == true && view != null) { view.goBack(); return }
            closeCompat()
            // Backing out of compatibility mode onto an engine page that is that same site: Back goes
            // past it in this tab's own history (per tab since 1.90), or to the new-tab page when the
            // tab was opened straight onto Gmail.
            val tab = activeTab
            if (tab != null && (needsCompat(tab.url) || tab.needsCompat)) {
                leftCompat.add(tab.id to tab.url)
                if (canGoBack.value) callEngine("window.novaNative && window.novaNative.back();")
                else callEngine("window.novaNative && window.novaNative.navigate(${jsString(homeUrl.value)});")
            }
            return
        }
        callEngine("window.novaNative && window.novaNative.back();")
    }

    fun goForward() {
        if (compatActive) { compatView?.goForward(); return }
        callEngine("window.novaNative && window.novaNative.forward();")
    }

    fun reload() {
        if (compatActive) { compatView?.reload(); return }
        callEngine("window.novaNative && window.novaNative.reload();")
    }

    fun stop() {
        if (compatActive) { compatView?.stopLoading(); return }
        navigatingTo.value = null
        callEngine("window.novaNative && window.novaNative.stop();")
    }

    fun newTab(url: String = homeUrl.value) {
        callEngine("window.novaNative && window.novaNative.createTab(${jsString(url)});")
    }

    /** Opens a URL in a fresh engine tab (context-menu "open in new tab" / popup targets). */
    // ── Links from other apps (ACTION_VIEW, see MainActivity) ─────────────────

    /** True once the engine has pushed its first state snapshot (window.novaNative is live). */
    private var engineReady = false

    /** A link that arrived before the engine booted; opened on the first snapshot. */
    private var pendingExternalUrl: String? = null

    fun openExternalLink(url: String) {
        if (engineReady) openInNewTab(url) else pendingExternalUrl = url
    }

    fun openInNewTab(url: String) {
        callEngine("window.novaNative && window.novaNative.openInNewTab(${jsString(url)});")
    }

    /** Toggles the engine's incognito (private browsing) session. */
    fun setIncognito(enabled: Boolean) {
        incognito.value = enabled
        callEngine("window.novaNative && window.novaNative.setIncognito($enabled);")
    }

    /** Toggles reader mode for the current page. State is refreshed from the engine's snapshot push. */
    fun toggleReader() {
        callEngine("window.novaNative && window.novaNative.toggleReader();")
    }

    fun closeTab(id: String) {
        callEngine("window.novaNative && window.novaNative.closeTab(${jsString(id)});")
    }

    fun selectTab(id: String) {
        callEngine("window.novaNative && window.novaNative.activateTab(${jsString(id)});")
    }

    /** Toggles a bookmark for the active tab through the engine's real BookmarkService. */
    /** Toggles a bookmark for the page on screen (the compatibility page, else the engine tab). */
    fun toggleBookmark() {
        val (title, url) = compat.value?.takeIf { compatActive }?.let { it.title.ifBlank { it.url } to it.url }
            ?: activeTab?.let { it.title to it.url } ?: return
        val existing = bookmarks.firstOrNull { it.url == url }
        if (existing != null) {
            callEngine("window.novaNative && window.novaNative.removeBookmark(${jsString(existing.id)});")
        } else {
            callEngine("window.novaNative && window.novaNative.addBookmark(${jsString(title)}, ${jsString(url)});")
        }
    }

    fun isBookmarked(url: String): Boolean = bookmarks.any { it.url == url }

    fun removeBookmark(id: String) {
        callEngine("window.novaNative && window.novaNative.removeBookmark(${jsString(id)});")
    }

    // ── Saved pages (offline copies; the engine builds them, SavedPagesStore keeps the files) ──

    internal val savedPagesStore = SavedPagesStore(File(application.filesDir, "saved"))
    val savedPages = mutableStateListOf<SavedPage>().apply { addAll(savedPagesStore.list()) }

    /** Saves the engine page on screen (the engine answers through NovaSavedPagesBridge). */
    fun savePage() {
        callEngine("window.novaNative && window.novaNative.savePage();")
    }

    /** NovaSavedPagesBridge result, on the main thread. */
    fun onPageSaved(page: SavedPage?, error: String?) {
        if (page != null) { savedPages.clear(); savedPages.addAll(savedPagesStore.list()) }
        android.widget.Toast.makeText(getApplication(), if (page != null) "Page saved" else error ?: "Couldn't save the page", android.widget.Toast.LENGTH_SHORT).show()
    }

    fun openSavedPage(id: String) = navigate("nova://saved?id=$id")

    fun removeSavedPage(id: String) {
        savedPagesStore.remove(id)
        savedPages.removeAll { it.id == id }
    }

    fun removeHistoryEntry(id: String) {
        callEngine("window.novaNative && window.novaNative.removeHistoryEntry(${jsString(id)});")
    }

    fun clearHistory() {
        callEngine("window.novaNative && window.novaNative.clearHistory();")
    }

    /**
     * Normalizes address-bar text into a navigable URL: adds scheme, or builds a
     * search query through the engine's configured default search engine
     * (searchTemplate, e.g. "https://duckduckgo.com/?q=%s").
     *
     * Delegates to [UrlInputResolver], which mirrors the engine's canonical
     * UrlParser normalization rules (localhost/IPv4/single-label hosts, bare
     * domains, explicit-scheme pass-through, search fallback).
     */
    fun resolveInput(input: String): String = UrlInputResolver.resolve(input, searchEngine.value.template)

    // ── Settings (native; see Settings.kt) ───────────────────────────────────

    private val settings = NovaSettings(application.getSharedPreferences("nova", android.content.Context.MODE_PRIVATE))

    /** Search engine for address-bar searches; overrides the engine's searchTemplate. */
    var searchEngine = mutableStateOf(settings.searchEngine)
        private set

    fun setSearchEngine(engine: SearchEngine) {
        settings.searchEngine = engine
        searchEngine.value = engine
    }

    /** Settings → Clear browsing data. */
    fun clearBrowsingData(history: Boolean, cookies: Boolean, downloads: Boolean, savedPages: Boolean = false) {
        if (savedPages) { savedPagesStore.clear(); this.savedPages.clear() }
        if (history) { clearHistory(); compatView?.clearHistory() }
        if (cookies) {
            this.cookies.clearAll()
            // Compatibility-mode sign-ins (Gmail…) live in the system WebView's own stores.
            runCatching {
                android.webkit.CookieManager.getInstance().removeAllCookies(null)
                android.webkit.CookieManager.getInstance().flush()
                android.webkit.WebStorage.getInstance().deleteAllData()
            }
            if (compat.value != null) closeCompat()
        }
        if (downloads) clearCompletedDownloads()
    }

    // ── Compatibility mode (system WebView for sites Nova's engine can't run; see CompatSites) ──

    /** The page shown in compatibility mode, and the tab it belongs to. */
    data class CompatPage(val tabId: String?, val url: String, val title: String, val progress: Int, val canGoBack: Boolean)

    // ── Blocked ads and trackers per tab ──────────────────────────────────────

    /** Requests compatibility mode blocked, per tab (the engine's own counts arrive in the snapshot). */
    private val compatBlocked = androidx.compose.runtime.mutableStateMapOf<String, com.nova.browser.model.BlockedCounts>()
    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /** Counts a request the compatibility WebView blocked (called on the WebView's network thread). */
    fun recordCompatBlocked(kind: AdHosts.Kind) {
        mainHandler.post {
            val tabId = compat.value?.tabId ?: return@post
            val c = compatBlocked[tabId] ?: com.nova.browser.model.BlockedCounts(0, 0)
            compatBlocked[tabId] = if (kind == AdHosts.Kind.AD) c.copy(ads = c.ads + 1) else c.copy(trackers = c.trackers + 1)
        }
    }

    /** Ads and trackers blocked in [tabId] so far: Nova's engine and compatibility mode together. */
    fun blockedFor(tabId: String?): com.nova.browser.model.BlockedCounts {
        val tab = tabs.firstOrNull { it.id == tabId }
        val c = tabId?.let { compatBlocked[it] }
        return com.nova.browser.model.BlockedCounts(
            ads = (tab?.adsBlocked ?: 0) + (c?.ads ?: 0),
            trackers = (tab?.trackersBlocked ?: 0) + (c?.trackers ?: 0),
        )
    }

    /** Non-null while a tab shows a compatibility-mode page. */
    var compat = mutableStateOf<CompatPage?>(null)
        private set

    private var compatView: WebView? = null

    /** True when the active tab shows its compatibility-mode page. */
    val compatActive: Boolean get() = compat.value?.let { it.tabId == activeTabId.value } ?: false

    fun needsCompat(url: String): Boolean = CompatSites.needsCompat(url, settings.compatOn, settings.compatOff)

    fun staysInCompat(url: String, isRedirect: Boolean): Boolean =
        CompatSites.staysInCompat(url, isRedirect, settings.compatOn, settings.compatOff)

    /** Shows [url] in compatibility mode in the active tab (the view loads it once attached). */
    fun openCompat(url: String) {
        navigatingTo.value = null
        compat.value = CompatPage(activeTabId.value, url, "", 0, false)
        compatView?.loadUrl(url)
    }

    /** Leaves compatibility mode: the tab shows its Nova engine page again. */
    fun closeCompat() {
        compatView?.stopLoading()
        compat.value = null // CompatWebView leaves the composition and its view is destroyed (onRelease)
    }

    fun detachCompatView(view: WebView) {
        if (compatView === view) compatView = null
    }

    /** A link in a compatibility-mode page to an ordinary site: Nova's engine opens it in this tab. */
    fun leaveCompatTo(url: String) {
        closeCompat()
        navigate(url)
    }

    fun attachCompatView(view: WebView) {
        compatView = view
        compat.value?.let { if (view.url != it.url) view.loadUrl(it.url) }
    }

    /** Page state pushed by CompatWebView's clients. */
    fun onCompatState(url: String?, title: String?, progress: Int?, canGoBack: Boolean) {
        val page = compat.value ?: return
        compat.value = page.copy(
            url = url?.takeIf { it.isNotBlank() && it != "about:blank" } ?: page.url,
            title = title ?: page.title,
            progress = progress ?: page.progress,
            canGoBack = canGoBack,
        )
    }

    /** The last compatibility page recorded in history (a page firing onPageFinished twice is one visit). */
    private var lastCompatVisit: String? = null

    /** A compatibility page finished loading: it goes into Nova's history like any other page. */
    fun onCompatPageFinished(url: String?, title: String?) {
        if (url.isNullOrBlank() || !url.startsWith("http") || incognito.value || url == lastCompatVisit) return
        lastCompatVisit = url
        callEngine("window.novaNative && window.novaNative.addHistoryEntry && window.novaNative.addHistoryEntry(${jsString(url)}, ${jsString(title ?: url)});")
    }

    /** The compatibility WebView's renderer died: drop the page; the tab shows its engine page. */
    fun onCompatRendererGone() {
        val view = compatView
        compatView = null
        compat.value = null
        runCatching { (view?.parent as? android.view.ViewGroup)?.removeView(view) }
        runCatching { view?.destroy() }
        compatGeneration.value++
    }

    /** Bumped when the compatibility WebView must be rebuilt. */
    var compatGeneration = mutableStateOf(0)
        private set

    /** Downloads from a compatibility-mode page carry its sign-in cookies (the system WebView's jar). */
    fun startCompatDownload(url: String, contentDisposition: String?, mimeType: String?, userAgent: String?) {
        val headers = buildMap {
            runCatching { android.webkit.CookieManager.getInstance().getCookie(url) }.getOrNull()?.let { put("Cookie", it) }
            userAgent?.let { put("User-Agent", it) }
        }
        downloader.start(url, parseDispositionFilename(contentDisposition), mimeType, compat.value?.url, headers)
    }

    /** Menu toggle: moves the current site into or out of compatibility mode, and remembers it. */
    fun toggleCompatForCurrentSite() {
        if (compatActive) {
            val url = compat.value?.url ?: return
            CompatSites.hostOf(url)?.let { host ->
                settings.compatOn = settings.compatOn - host
                settings.compatOff = settings.compatOff + host
            }
            closeCompat()
            navigate(url)
        } else {
            val url = activeTab?.url ?: return
            val host = CompatSites.hostOf(url) ?: return
            settings.compatOff = settings.compatOff - host
            settings.compatOn = settings.compatOn + host
            openCompat(url)
        }
    }

    /** Address-bar suggestions for [text] (see AddressSuggestions). */
    fun suggestionsFor(text: String): List<AddressSuggestion> =
        AddressSuggestions.suggest(text, history.toList(), bookmarks.toList(), searchEngine.value.template)

    /** True for the engine's start pages, which the native New Tab page covers. */
    fun isNewTabUrl(url: String): Boolean = url.isBlank() || url == homeUrl.value || url.startsWith("about:")

    val appVersion: String
        get() = runCatching {
            val app = getApplication<Application>()
            app.packageManager.getPackageInfo(app.packageName, 0).versionName ?: ""
        }.getOrDefault("")

    companion object {
        private const val TAG = "BrowserViewModel"
    }
}

/** WebView capture resources that need an Android runtime permission. */
internal val WEB_RESOURCE_PERMISSIONS = mapOf(
    PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA,
    PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
)

/** The requested resources a page may have: those needing no permission, or whose permission was granted. */
internal fun grantableResources(resources: Array<String>, granted: Map<String, Boolean>): Array<String> =
    resources.filter { r -> WEB_RESOURCE_PERMISSIONS[r]?.let { granted[it] == true } ?: true }.toTypedArray()
