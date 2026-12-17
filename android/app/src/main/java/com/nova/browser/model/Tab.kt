package com.nova.browser.model

/**
 * Mirrors one entry of the engine's ChromeStateSnapshot.tabs (see
 * src/ui/pages/browser-window.ts). The engine — not this Kotlin layer — owns
 * tab lifecycle and navigation state; NovaStateBridge.onStateChanged() parses
 * the JSON snapshot pushed from window.novaNative and replaces this list
 * wholesale on every change. There is no local mutation of Tab fields here.
 */
data class Tab(
    val id: String,
    val url: String,
    val title: String,
    val active: Boolean,
    val pinned: Boolean,
    val loading: Boolean,
    /** Load error from the last failed navigation, null when the tab is healthy. */
    val error: PageError?,
    /** Ads and trackers Nova's engine blocked in this tab since it was opened (snapshot `blocked`). */
    val adsBlocked: Int = 0,
    val trackersBlocked: Int = 0,
    /** The page is a bot check (Cloudflare's "Just a moment…") the engine can't run: compatibility mode passes it. */
    val needsCompat: Boolean = false,
)

/** Ads and trackers blocked in one tab: the engine's and compatibility mode's together. */
data class BlockedCounts(val ads: Int, val trackers: Int) {
    val total: Int get() = ads + trackers
}

/**
 * Mirrors the per-tab `error` object pushed in ChromeStateSnapshot (code /
 * description / url), rendered by the native error page.
 */
data class PageError(
    val code: String,
    val description: String,
    val url: String
)

/** Mirrors one entry from the engine's real BookmarkService (see listBookmarksExternal() in browser-window.ts). */
data class Bookmark(
    val id: String,
    val title: String,
    val url: String
)

/** Mirrors one entry from the engine's real HistoryService (see listHistoryExternal() in browser-window.ts). */
data class HistoryEntry(
    val id: String,
    val title: String,
    val url: String,
    val visitedAt: Long
)
