package com.nova.browser

import org.junit.Assert.assertEquals
import org.junit.Test
import java.net.URI

class SettingsTest {
    @Test
    fun searchEngineChoiceDrivesAddressBarSearches() {
        assertEquals("https://duckduckgo.com/?q=cats%20and%20dogs",
            UrlInputResolver.resolve("cats and dogs", SearchEngine.DUCKDUCKGO.template))
        assertEquals("https://example.com", UrlInputResolver.resolve("example.com", SearchEngine.BRAVE.template))
    }

    @Test
    fun unknownStoredEngineFallsBackToNovaSearch() {
        assertEquals(SearchEngine.NOVA, SearchEngine.fromId(null))
        assertEquals(SearchEngine.NOVA, SearchEngine.fromId("ASK_JEEVES"))
        assertEquals(SearchEngine.BING, SearchEngine.fromId("BING"))
    }

    @Test
    fun novaSearchOpensNovasOwnResultsPage() {
        assertEquals("nova://search?q=best%20pizza", UrlInputResolver.resolve("best pizza", SearchEngine.NOVA.template))
        assertEquals("https://example.com", UrlInputResolver.resolve("example.com", SearchEngine.NOVA.template))
    }

    @Test
    fun theAddressBarShowsNovaSearchWordsNotTheAddress() {
        val url = UrlInputResolver.resolve("weather today & tomorrow", SearchEngine.NOVA.template)
        assertEquals("weather today & tomorrow", com.nova.browser.ui.components.novaSearchQuery(url))
        assertEquals(null, com.nova.browser.ui.components.novaSearchQuery("https://example.com/search?q=x"))
        assertEquals(null, com.nova.browser.ui.components.novaSearchQuery("nova://search?q=%zz")) // malformed: the address shows
    }

    @Test
    fun anInstallOnGoogleMovesToNovaSearchOnceThenTheChoiceSticks() {
        val prefs = memoryPrefs(mutableMapOf("searchEngine" to "GOOGLE"))
        assertEquals(SearchEngine.NOVA, NovaSettings(prefs).searchEngine)
        NovaSettings(prefs).searchEngine = SearchEngine.DUCKDUCKGO
        assertEquals(SearchEngine.DUCKDUCKGO, NovaSettings(prefs).searchEngine) // a later start keeps the user's pick
    }

    /** SharedPreferences over a map (JUnit only here, no Android runtime). */
    private fun memoryPrefs(map: MutableMap<String, Any?>): android.content.SharedPreferences {
        val editor = java.lang.reflect.Proxy.newProxyInstance(javaClass.classLoader, arrayOf(android.content.SharedPreferences.Editor::class.java)) { proxy, m, a ->
            when {
                m.name.startsWith("put") -> { map[a!![0] as String] = a[1]; proxy }
                m.name == "commit" -> true
                else -> null // apply()
            }
        }
        return java.lang.reflect.Proxy.newProxyInstance(javaClass.classLoader, arrayOf(android.content.SharedPreferences::class.java)) { _, m, a ->
            when (m.name) {
                "edit" -> editor
                "contains" -> map.containsKey(a!![0])
                else -> map[a!![0] as String] ?: a[1] // getString / getBoolean / getStringSet with their defaults
            }
        } as android.content.SharedPreferences
    }

    @Test
    fun clearAllRemovesNormalAndIncognitoCookies() {
        val h = NovaCookieHandler(NativeCookieJar(null))
        val site = URI("https://shop.test/")
        h.put(site, mapOf("Set-Cookie" to listOf("sid=1; Path=/; Max-Age=3600")))
        h.incognito = true
        h.put(site, mapOf("Set-Cookie" to listOf("p=1; Path=/")))
        h.clearAll()
        assertEquals(emptyMap<String, List<String>>(), h.get(site, emptyMap()))
        h.incognito = false
        assertEquals(emptyMap<String, List<String>>(), h.get(site, emptyMap()))
    }
}
