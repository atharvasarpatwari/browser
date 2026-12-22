package com.nova.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.CookieHandler
import java.net.URI
import java.util.UUID

/**
 * Android side of the attack catalog (doc/2026-12-19-security-attack-catalog.md): the app's own
 * cookie store, saved-page files, links from other apps and typed addresses.
 *
 * Every test asserts the SECURE behaviour. `knownHole("VULN-nn")` wraps one that the app fails
 * today (like vitest's it.fails): it passes while the hole is open and fails once it is closed,
 * so the wrapper can be removed.
 */
class AttackSurfaceTest {
    private fun handler() = NovaCookieHandler(NativeCookieJar(null))
    private fun header(h: CookieHandler, uri: String) = h.get(URI(uri), emptyMap())["Cookie"]?.joinToString("; ") ?: ""
    private fun setCookie(h: CookieHandler, uri: String, value: String) = h.put(URI(uri), mapOf("Set-Cookie" to listOf(value)))

    private fun knownHole(id: String, secure: () -> Unit) {
        try {
            secure()
        } catch (_: AssertionError) {
            return
        }
        throw AssertionError("$id is fixed: replace knownHole with the plain assertion")
    }

    // ── Cookies ──────────────────────────────────────────────────────────────

    @Test
    fun aSiteCannotSetCookiesForAnUnrelatedOrSiblingDomain() {
        val h = handler()
        setCookie(h, "https://evil.test/", "a=1; Domain=bank.test; Path=/")
        setCookie(h, "https://a.shop.test/", "b=1; Domain=b.shop.test; Path=/")
        assertEquals("", header(h, "https://bank.test/"))
        assertEquals("", header(h, "https://b.shop.test/"))
    }

    @Test
    fun aSiteCannotSetCookiesForAPublicSuffix() {
        // Cookie tossing: evil.com plants a session cookie on every .com site (login CSRF, fixation).
        val accepted = listOf(
            Triple("https://evil.com/", "com", "https://bank.com/"),
            Triple("https://evil.com/", ".com", "https://bank.com/"),
            Triple("https://evil.co.uk/", "co.uk", "https://bank.co.uk/"),
            Triple("https://evil.github.io/", "github.io", "https://victim.github.io/"),
        ).filter { (from, domain, victim) ->
            val h = handler()
            setCookie(h, from, "sid=attacker; Domain=$domain; Path=/")
            header(h, victim).isNotEmpty()
        }.map { it.second }
        println("public suffixes accepted: $accepted")
        knownHole("VULN-35 (Android)") { assertEquals(emptyList<String>(), accepted) }
    }

    @Test
    fun anHttpPageCannotPlantASecureCookie() {
        val h = handler()
        setCookie(h, "http://bank.test/", "planted=1; Secure; Path=/")
        knownHole("VULN-36 (Android)") { assertEquals("", header(h, "https://bank.test/")) }
    }

    @Test
    fun anHttpPageCannotReplaceASecureCookie() {
        val h = handler()
        setCookie(h, "https://bank.test/", "sid=good; Secure; Path=/")
        setCookie(h, "http://bank.test/", "sid=attacker; Path=/")
        knownHole("VULN-36b (Android)") { assertEquals("sid=good", header(h, "https://bank.test/")) }
    }

    @Test
    fun cookiePrefixRulesHold() {
        val accepted = listOf(
            "__Host-sid=x; Secure; Path=/; Domain=bank.test",
            "__Host-sid=x; Path=/",
            "__Host-sid=x; Secure; Path=/app",
            "__Secure-sid=x; Path=/",
        ).filter { cookie ->
            val h = handler()
            setCookie(h, "https://bank.test/app/", cookie)
            header(h, "https://bank.test/app/").isNotEmpty()
        }
        println("prefix rules broken by: $accepted")
        knownHole("VULN-37 (Android)") { assertEquals(emptyList<String>(), accepted) }
    }

    @Test
    fun scriptCookiesCannotSmuggleControlCharactersIntoTheHeader() {
        val h = handler()
        h.setFromScript("https://bank.test/", "a=b\r\nX-Injected: 1")
        h.setFromScript("https://bank.test/", "c=d\u0000e")
        // A CR/LF in the Cookie header makes the HTTP stack refuse every request to the site.
        knownHole("VULN-38 (Android)") { assertFalse(header(h, "https://bank.test/").any { it == '\r' || it == '\n' || it == '\u0000' }) }
    }

    @Test
    fun scriptsOnOneSiteNeverSeeAnotherSitesCookies() {
        val h = handler()
        setCookie(h, "https://bank.test/", "theme=dark; Path=/")
        assertEquals("", h.getForScript("https://evil.test/"))
        assertEquals("", h.getForScript("https://bank.test.evil.test/"))
        assertEquals("", h.getForScript("file:///data/data/com.nova.browser/files/nova-cookies.json"))
    }

    @Test
    fun pathScopedCookieIsNotSentToALookalikePath() {
        val h = handler()
        setCookie(h, "https://bank.test/admin/", "a=1; Path=/admin")
        assertEquals("", header(h, "https://bank.test/administrator"))
    }

    // ── Saved pages ──────────────────────────────────────────────────────────

    @Test
    fun savedPageIdsFromJavaScriptCannotNameOtherFiles() {
        val id = UUID.randomUUID().toString()
        for (bad in listOf(
            "..", "../", "/data/data/com.nova.browser/shared_prefs/nova.xml", "C:\\x", "%2e%2e%2fshared_prefs", "$id/..",
            "$id\n", " $id", "$id\u0000.html", "$id.html", id.uppercase(), "../$id",
        )) {
            assertFalse(bad, SavedPagesStore.validId(bad))
        }
    }

    // ── Links from other apps ────────────────────────────────────────────────

    @Test
    fun linksFromOtherAppsOpenOnlyIfTheyAreHttp() {
        for (bad in listOf(
            "nova://settings", "about:blank", "data:text/html,<script>alert(1)</script>", "content://com.nova.browser.fileprovider/downloads/x",
            "intent:#Intent;component=com.nova.browser/.MainActivity;end", "JaVaScRiPt:alert(1)", " javascript:alert(1)",
            "market://details?id=x", "httpx://evil.test", "file:///data/data/com.nova.browser/files/nova-cookies.json",
        )) {
            assertFalse(bad, isWebLink(bad))
        }
        assertTrue(isWebLink("https://bank.test/login"))
    }

    // ── Typed addresses ──────────────────────────────────────────────────────

    @Test
    fun typedScriptAndLocalAddressesAreNotOpened() {
        // Self-XSS: "paste this into the address bar" scams. Chrome drops a pasted javascript: prefix.
        val ddg = "https://duckduckgo.com/?q=%s"
        val opened = listOf(
            "javascript:alert(document.cookie)", "JAVASCRIPT:alert(1)", " javascript:alert(1)", "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)", "file:///data/data/com.nova.browser/files/nova-cookies.json", "intent://x#Intent;end",
        ).filter { typed ->
            val resolved = UrlInputResolver.resolve(typed, ddg).trim().lowercase()
            listOf("javascript:", "data:", "vbscript:", "file:", "intent:").any { resolved.startsWith(it) }
        }
        println("typed addresses opened as-is: $opened")
        knownHole("VULN-43 (Android)") { assertEquals(emptyList<String>(), opened) }
    }
}
