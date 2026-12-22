package com.nova.browser

import android.content.SharedPreferences

/** Address-bar search engines offered in Settings. Nova Search is Nova's own: results from the pages it has indexed. */
enum class SearchEngine(val label: String, val template: String) {
    NOVA("Nova Search", "nova://search?q=%s"),
    GOOGLE("Google", "https://www.google.com/search?q=%s"),
    DUCKDUCKGO("DuckDuckGo", "https://duckduckgo.com/?q=%s"),
    BING("Bing", "https://www.bing.com/search?q=%s"),
    BRAVE("Brave Search", "https://search.brave.com/search?q=%s");

    companion object {
        /** Unknown or missing ids (e.g. an old prefs value) fall back to Nova Search. */
        fun fromId(id: String?): SearchEngine = entries.firstOrNull { it.name == id } ?: NOVA
    }
}

/** User preferences that live natively (SharedPreferences "nova"). */
class NovaSettings(private val prefs: SharedPreferences) {
    init {
        // Once, on the first start with Nova Search: installs that had Google (the old default) or another engine move
        // to it. A choice made in Settings after that sticks.
        if (!prefs.getBoolean(KEY_NOVA_SEARCH_SWITCH, false)) {
            prefs.edit().putString(KEY_SEARCH_ENGINE, SearchEngine.NOVA.name).putBoolean(KEY_NOVA_SEARCH_SWITCH, true).apply()
        }
    }

    var searchEngine: SearchEngine
        get() = SearchEngine.fromId(prefs.getString(KEY_SEARCH_ENGINE, null))
        set(value) { prefs.edit().putString(KEY_SEARCH_ENGINE, value.name).apply() }

    /** Sites the user switched into compatibility mode (see CompatSites). */
    var compatOn: Set<String>
        get() = prefs.getStringSet(KEY_COMPAT_ON, null)?.toSet() ?: emptySet()
        set(value) { prefs.edit().putStringSet(KEY_COMPAT_ON, value).apply() }

    /** Default compatibility sites the user switched back to Nova's engine. */
    var compatOff: Set<String>
        get() = prefs.getStringSet(KEY_COMPAT_OFF, null)?.toSet() ?: emptySet()
        set(value) { prefs.edit().putStringSet(KEY_COMPAT_OFF, value).apply() }

    /** Private mode was on, so the WebView's disk cache may hold video files from it (see BrowserViewModel.applySnapshot). */
    var privateCache: Boolean
        get() = prefs.getBoolean(KEY_PRIVATE_CACHE, false)
        set(value) { prefs.edit().putBoolean(KEY_PRIVATE_CACHE, value).apply() }

    private companion object {
        const val KEY_SEARCH_ENGINE = "searchEngine"
        const val KEY_COMPAT_ON = "compatOn"
        const val KEY_COMPAT_OFF = "compatOff"
        const val KEY_NOVA_SEARCH_SWITCH = "novaSearchSwitchDone"
        const val KEY_PRIVATE_CACHE = "privateCache"
    }
}
