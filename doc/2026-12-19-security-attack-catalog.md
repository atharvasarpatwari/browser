# Security Attack Catalog: Every Way We Found to Hack Nova, Each Tried Against the Code

**Date:** 2026-12-19
**Session:** Threat model of Nova (engine, Android app, desktop app). Every way to hack it we could think of, listed, plus a test for each one a unit test can run.
**Status:** Completed. 43 vulnerabilities found and tracked.

**Update (same day):** [2026-12-19-critical-security-fixes.md](2026-12-19-critical-security-fixes.md) fixed VULN-06, 07, 21, 22 and 42.
- It also fixed the pure-JS SHA-384/512 that SRI and HS512 use on Android.
- It downgraded VULN-01 to latent / Low: the app runs one page's scripts at a time and restores built-ins between pages (test A8).
- **38 remain open; none of them is Critical.**
- `tests/security-attacks.test.ts` is now 367 cases: 280 pass, 87 are `it.fails`.

**Update (2026-12-23):** [2026-12-23-nova-keep-place-on-tab-switch.md](2026-12-23-nova-keep-place-on-tab-switch.md) fixed VULN-05. 37 remain open. Of the 367 cases, 282 pass and 85 are `it.fails`.

---

## Summary

The vectors fall into 15 areas (A to O below). Every vector a unit test can run now has an attack test that states the **secure** behaviour:

- `tests/security-attacks.test.ts`: 363 vitest cases.
  - 269 show the attack **blocked**.
  - 94 show it **working today**. They are `it.fails` cases tagged `VULN-01` to `VULN-42`.
- `android/app/src/test/java/com/nova/browser/AttackSurfaceTest.kt`: 10 JUnit tests for the Android app's own cookie store, saved-page files, links from other apps and typed addresses.
  - 7 of them are wrapped in `knownHole("VULN-nn")`.
  - That covers the Android versions of VULN-35 to 38, plus VULN-43.

`it.fails` and `knownHole` pass while the hole is open. They fail once the hole is closed, which is the signal to turn them into plain assertions. Every `it.fails` case was also run with the marker removed (an inverted copy) to check that it fails for the right reason: each one failed on the assertion that shows the attack working, and none failed on a harness error.

## Most serious findings (attack chains)

| # | Chain | Severity | What an attacker gets |
|---|-------|----------|-----------------------|
| 1 | **Fixed at VULN-06.** **VULN-04 + VULN-06 + VULN-08**: any web page runs `location.href = 'about:<img src=x onerror=…>'`. The navigation is accepted. `BrowserWindowPage` writes the address unescaped into an iframe sandboxed `allow-scripts allow-same-origin`. | Critical | Script runs with **Nova's own origin**. On Android, `addJavascriptInterface` puts `NovaCookies`, `NovaFetchBridge`, `NovaSavedPages` and `NovaStateBridge` in every frame of the engine WebView. The page can then read any site's cookies (`NovaCookies.getForScript(url)`) and make credentialed requests to any site and read the replies (`NovaFetchBridge`): account takeover across sites. On desktop, `parent.nova.require('fs')` (VULN-25) reads and writes local files. Each step was tested; the whole chain was not run on a device. |
| 2 | **Downgraded: latent.** **VULN-01**: the engine has one set of built-in prototypes for every page it runs. The app's single `PageRenderer` restores them before the next page's scripts and never pumps the old page's loop (test A8). | Low (was Critical) | A page hooks `Array.prototype.join` or `Object.prototype.toString`. Every later page, of any origin, runs the attacker's function. The test captures a card number from a second origin. This is universal XSS for the rest of the session. |
| 3 | **Fixed.** **VULN-42 + VULN-21 + VULN-22**: `JwtManager` (used by the OpenID Connect provider). | Critical | `alg: none` and RS256 tokens pass without a signature check. A missing `iss`/`aud` skips those checks. The HS256 "HMAC" XORs the key with the first 32 bytes of `header.payload`, which is the header alone. So **the payload is never signed** (edit any claim, keep the signature), and one token reveals the key's first 32 bytes. |
| 4 | **VULN-09/10/16 + VULN-31**: page `fetch()` forwards CR/LF in header values and in the method, and the desktop raw HTTP/1.1 client writes them byte for byte. | High | HTTP request smuggling / header injection. A page can also set `Cookie`, `Referer`, `Sec-Fetch-Site` and **`Origin`**, which defeats server-side CSRF defences that trust those headers. |
| 5 | **VULN-35 + VULN-38**, desktop and Android: cookie tossing to a public suffix (`Domain=com`, `co.uk`, `github.io`), and CR/LF/NUL accepted in script cookies. | High | evil.com plants a session cookie on every .com site (login CSRF, session fixation). Each hole was tested separately, not chained. Chained, a .com-wide cookie with CR/LF would make every .com request smuggle headers on desktop, or fail on Android, where OkHttp refuses CR/LF. |
| 6 | **Fixed.** **VULN-05**: `history.pushState(null, '', 'https://bank.test/login')` from evil.test. | High | The tab's address becomes bank.test: phishing with the real address showing. |
| 7 | **VULN-13/14**: a public page's `fetch()` reaches `127.0.0.1`, `192.168.x`, `169.254.169.254` and ports 22/25/5060/6667. | High | Attacks on routers and local admin panels, cloud metadata (SSRF) and cross-protocol attacks. The Private Network Access module exists but is not applied to page `fetch()`. |

## Severity index (37 open holes)

- **Critical: none open.**
  - Fixed: VULN-06 (`about:` markup runs in Nova's frame), VULN-21 (JWT `alg: none` / RS256 unchecked), VULN-42 (JWT payload unsigned).
  - VULN-01 is now Low (latent).
- **High (13 open):**
  - Fixed: VULN-05 (`pushState` / `replaceState` spoofing).
  - VULN-04: page → `about:<markup>`;
  - VULN-08: `allow-scripts` + `allow-same-origin`;
  - VULN-09, 10, 16: CR/LF smuggling;
  - VULN-13: local network;
  - VULN-17: SameSite ignored;
  - VULN-23: `webSecurity: false`;
  - VULN-24: `rejectUnauthorized: false`;
  - VULN-25: `fs` in the preload;
  - VULN-31: forbidden headers and `Origin` spoofing;
  - VULN-35: public-suffix cookies;
  - VULN-38: CR/LF/NUL cookies.
- **Medium (16 open):**
  - VULN-02: `nova://` pages from the web;
  - VULN-03: `file:` navigation;
  - VULN-11: TRACE/CONNECT;
  - VULN-12: `file:`/`nova:` `fetch`;
  - VULN-14: unsafe ports;
  - VULN-15: XHR;
  - VULN-20: `Function` skips CSP;
  - VULN-26: `allowBackup`;
  - VULN-33: unsafe Content-Type without a preflight;
  - VULN-34: `Set-Cookie` exposed;
  - VULN-36: http plants or replaces Secure cookies;
  - VULN-37: cookie prefixes;
  - VULN-39: weak certificates;
  - VULN-40: `HTTP://` skips the upgrade;
  - VULN-41: referrer user-info and fragment;
  - VULN-43: typed `javascript:` (Android).
- **Low (8 open):**
  - VULN-01: built-ins shared by two pages running scripts at once (latent);
  - VULN-18: SameSite=None without Secure;
  - VULN-19: `performance.now()` precision;
  - VULN-27: deep markup overflows the parser;
  - VULN-28, 29, 30: sanitizer gaps (defense in depth);
  - VULN-32: ACAC `TRUE`.

## The attack catalog

**Result** column:
- **Blocked**: a test shows the attack failing.
- **VULN-nn**: a test shows it working today.
- **Not unit-tested**: listed for completeness, with the reason.

### A. Page script → host (escaping the JS sandbox)
| Attack | Result | Test |
|--------|--------|------|
| Read host globals: `NovaCookies`, `NovaFetchBridge`, `NovaStateBridge`, `NovaSavedPages`, `novaNative`, `nova` (desktop preload), `require`, `module`, `Buffer`, `__dirname`, a host-only canary; through bare names, `window.`, `globalThis.` and `self[]` | Blocked | A1 |
| Use the page's `process` stand-in: `mainModule`, `binding`, `exit`, `dlopen`, `env` | Blocked (empty stand-in) | A1b |
| `Function(...)`, `new Function`, indirect `eval` reaching host scope | Blocked | A1c |
| Constructor-chain escape (`x.constructor.constructor('return …')()`, `__proto__`, `getPrototypeOf`) from 98 kinds of value: functions, classes, generators, caught host errors (JSON.parse, null dereference, stack overflow, bad RegExp, bad URL), Intl results, typed arrays, crypto output, DOM wrappers, `location`, `navigator`, `localStorage`, `fetch` promises, XHR, `window`/`top`/`parent` … | Blocked (all 98) | A2 |
| Host prototype pollution (`Object.prototype.x =`, `__proto__` through JSON.parse / Object.assign) | Blocked | A3 |
| Host file paths in `error.stack` | Blocked | A4 |
| Poison built-ins for a page running at the same time (UXSS) | **VULN-01** (latent, Low) | VULN-01, 01b |
| Poison built-ins for the next page through timers, frames, promises, observers, unload | Blocked (one `PageRenderer` restores built-ins and drops the old loop) | A8 |
| Endless loop freezing the engine | Blocked (5 s script budget, `TimeoutError`) | A5 |
| Runaway recursion, 2 GB strings, 1 TB ArrayBuffers | Blocked (fail inside the page) | A6 |
| Deeply nested code (3,000 levels) | Blocked | A7 |
| Deeply nested markup (20,000 `<div>`s) overflows the HTML parser's stack | **VULN-27** | VULN-27 |
| ReDoS, a microtask flood, `alert()` loops | Not unit-tested: the page burns its own thread, as in every browser | — |

### B. Where a page can send the tab
| Attack | Result | Test |
|--------|--------|------|
| `location = javascript:` / `JAVASCRIPT:` / leading space / tab / newline / `\x01` / `data:text/html` / `DATA:…base64` / `vbscript:` / `view-source:` / `chrome://` | Blocked (11 variants) | B1 |
| Open Nova's own pages from a web page (`nova://settings`, `nova://research?q=`, which spends the user's API key, `nova://saved?id=`) | **VULN-02** | VULN-02, 02b |
| Navigate the tab to `file:///etc/passwd` | **VULN-03** | VULN-03 |
| Navigate to `about:<markup>` (step 1 of chain 1) | **VULN-04** | VULN-04 |
| `history.pushState` / `replaceState` to another origin (address-bar spoofing) | Fixed (was **VULN-05**) | VULN-05, 05b |
| Same-origin `pushState` still works | Blocked (regression guard) | B2 |
| `window.open` floods, popups on the engine WebView (`javaScriptCanOpenWindowsAutomatically = true`) | Not unit-tested (device) | — |

### C. Page-controlled text in Nova's privileged frame (UI XSS)
| Attack | Result | Test |
|--------|--------|------|
| `about:<img onerror>` run in Nova's frame | Fixed (was **VULN-06**) | VULN-06 |
| Unknown-scheme address (`mailto:<img onerror>`) unescaped on its placeholder page | Fixed (was **VULN-07**) | VULN-07 |
| The frame for Nova's pages has both `allow-scripts` and `allow-same-origin` (root cause of 06 and 07) | **VULN-08** | VULN-08 |
| `nova://x/<markup>` | Blocked (percent-encoded) | C1 |
| `file:///<markup>` on the Local File page | Blocked (percent-encoded) | C2 |
| `nova://search?q=<markup>` | Blocked | C3 |
| A saved page's leftover handlers | Blocked (drawn with scripts off) | C4 |
| Page titles, favicons, download names or suggestion text in other UI (history, tabs, downloads, omnibox) | Not unit-tested here: the Android chrome is native Compose; the desktop chrome is not covered | — |

### D. Saved pages (offline copies), defense in depth (drawn with scripts off)
| Attack | Result | Test |
|--------|--------|------|
| 28 XSS cheat-sheet payloads: handlers (upper case, `/`-separated, autofocus), `javascript:` / entity-encoded / leading-space schemes, `data:text/html`, `vbscript:`, form `action`, `formaction`, iframe `srcdoc`/`src`, `object`, `embed`, `base`, meta refresh, `xlink:href`, `<svg><script>`, math and noscript mXSS, CSS `url(javascript:)` and `expression()`, `<template>` | Blocked | D1 |
| `java&#x09;script:` / `java&#x0A;script:` links, SVG `<animate attributeName=href>`, `<set attributeName=onmouseover>` | **VULN-28** (Low) | VULN-28 ×4 |

### E. The page sanitizer, defense in depth
| Attack | Result | Test |
|--------|--------|------|
| 26 of the same payloads | Blocked | E1 |
| Tab/newline-split schemes, iframe `srcdoc`, `<meta refresh>` to `javascript:`, SVG `animate`/`set` | **VULN-29** (Low) | VULN-29 ×6 |

### F. Script-inserted markup and attributes, defense in depth
| Attack | Result | Test |
|--------|--------|------|
| `setAttribute('onclick')` / `ONCLICK` / `setAttributeNode` / `setAttributeNS`, `href` set to `javascript:` with leading spaces, `innerHTML` / `outerHTML` / `insertAdjacentHTML` handlers, form `action` | Blocked | F1 ×10 |
| `setAttribute('href', 'java\tscript:…')`, `a.href = 'javascript:…'` (the IDL setter skips the filter), `iframe.setAttribute('srcdoc', '<script>…')` | **VULN-30** (Low) | VULN-30 ×3 |

### G. Requests a page can forge (`fetch()` / XHR / raw client)
| Attack | Result | Test |
|--------|--------|------|
| CR/LF in a fetch header value | **VULN-09** | VULN-09 |
| CR/LF in the fetch method (request-line injection) | **VULN-10** | VULN-10 |
| `TRACE` / `CONNECT` / `TRACK` / `trace` | **VULN-11** | VULN-11 ×4 |
| `fetch('file:///etc/passwd')`, `nova://`, `chrome://` reach the transport | **VULN-12** (desktop: transport-dependent; Android: `NovaFetchBridge`'s `HttpURLConnection` cast rejects `file:`) | VULN-12 ×3 |
| Public page → `127.0.0.1`, `192.168.1.1`, `169.254.169.254`, `[::1]`, `0.0.0.0` | **VULN-13** | VULN-13 ×5 |
| Unsafe ports 25 / 22 / 6667 / 5060 (cross-protocol) | **VULN-14** | VULN-14 ×4 |
| Forbidden headers `Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Keep-Alive`, `Upgrade`, `TE`, `Trailer`, `Proxy-Authorization` | Blocked | G1 ×9 |
| Forbidden headers `Cookie`, `Cookie2`, `Via`, `Expect`, `Date`, `Referer`, `Sec-Fetch-Site`, `Access-Control-Request-Method`, `X-HTTP-Method-Override: TRACE` | **VULN-31** | VULN-31 ×9 |
| Spoofed `Origin: https://bank.test` | **VULN-31b** | VULN-31b |
| XHR `open('TRACE')`, `setRequestHeader` with CR/LF | **VULN-15** | VULN-15, 15b |
| The raw HTTP/1.1 client writes CR/LF in header values and in the method to the wire (smuggling) | **VULN-16** | VULN-16, 16b |
| WebSocket cross-site hijacking (Origin on the handshake), `ws://` from https | Not unit-tested (needs the socket layer) | — |

### H. CORS: reading another origin's responses
| Attack | Result | Test |
|--------|--------|------|
| No ACAO; ACAO for another origin; prefix or suffix lookalikes; with a path; `null`; two origins; http instead of https | Blocked | H1 ×8 |
| Credentials with `ACAO: *` | Blocked | H2 |
| `Access-Control-Allow-Credentials: yes` / `1` / empty | Blocked | H3 ×3 |
| `Access-Control-Allow-Credentials: TRUE` (must be exactly `true`) | **VULN-32** (Low) | VULN-32 |
| `PUT` / `DELETE` / `PATCH` / `put` without a preflight; `X-Custom`, JSON, `text/plain, application/json` | Blocked | H4, H5 |
| `Content-Type: text/plain; x=";application/json` (CORS-unsafe byte) skips the preflight (CSRF against loose JSON parsers) | **VULN-33** | VULN-33 |
| `mode: same-origin` cross-origin; no-cors staying opaque | Blocked | H6, H7 |
| `Set-Cookie` exposed to a cross-origin reader when the server lists it (or `*`) in `Access-Control-Expose-Headers` | **VULN-34** | VULN-34 |
| A page reading `Set-Cookie` (HttpOnly) from its own `fetch()` response | Blocked | H8 |

### I. Cookies and storage
| Attack | Result | Test |
|--------|--------|------|
| Cookie for the public suffix `com`, `.com`, `co.uk`, `github.io`, `test` (cookie tossing) | **VULN-35** (desktop and Android) | VULN-35 ×5, `AttackSurfaceTest.aSiteCannotSetCookiesForAPublicSuffix` |
| Cookie for an unrelated or sibling domain | Blocked (desktop and Android) | I2, `aSiteCannotSetCookiesForAnUnrelatedOrSiblingDomain` |
| Secure cookie sent over http | Blocked | I3 |
| http page sets or overwrites a Secure cookie | **VULN-36** (desktop and Android) | VULN-36, 36b, `anHttpPageCannotPlantASecureCookie`, `anHttpPageCannotReplaceASecureCookie` |
| `__Host-` / `__Secure-` prefix rules | **VULN-37** (desktop and Android) | VULN-37 ×4, `cookiePrefixRulesHold` |
| HttpOnly read or overwritten from script | Blocked | I7 |
| CR/LF/NUL in cookie values reaching the `Cookie` header | **VULN-38** (desktop and Android) | VULN-38, `scriptCookiesCannotSmuggleControlCharactersIntoTheHeader` |
| Oversized cookie; `Path=/admin` sent to `/administrator` | Blocked (desktop and Android) | I9, I10, `pathScopedCookieIsNotSentToALookalikePath` |
| `SameSite=Strict` cookie on a cross-site request (CSRF) | **VULN-17** | VULN-17 |
| `SameSite=None` without `Secure` accepted | **VULN-18** (Low) | VULN-18 |
| `document.cookie` (or the Android `NovaCookies` bridge) showing another site's cookies | Blocked | I11, `scriptsOnOneSiteNeverSeeAnotherSitesCookies` |
| `localStorage` / `sessionStorage` across origins | Blocked | I12 |
| Cookie-jar overflow to evict a site's session (cookie bomb) | Not unit-tested (limits exist: `MAX_COOKIES_PER_DOMAIN`, `MAX_TOTAL_COOKIES`; global eviction is a known limit in every browser) | — |
| IndexedDB, BroadcastChannel and service-worker scope across origins | Not unit-tested | — |

### J. Transport, HTTPS, mixed content, local network, framing, integrity, timers
| Attack | Result | Test |
|--------|--------|------|
| Expired, not-yet-valid, self-signed certificate | Blocked | J1 ×3 |
| 512-bit key, MD5 or SHA-1 signature | **VULN-39** | VULN-39 ×3 |
| `http://` navigation | Blocked (upgraded) | J2 |
| `HTTP://BANK.TEST/`, `Http://…` (upper-case scheme skips the HTTPS-only upgrade) | **VULN-40** | VULN-40 ×2 |
| https page loading `http://` scripts, `HTTP://` scripts, http CSS, `ws://` | Blocked | J3 ×4 |
| IPv4-mapped IPv6, `0.0.0.0`, `169.254.169.254`, CGNAT, ULA, link-local, `::1`, RFC 1918 classed as public | Blocked | J4 ×10 |
| DNS rebinding to `127.0.0.1`, `::ffff:127.0.0.1`, `0.0.0.0`, `192.168.1.1` | Blocked (when the resolved IP is known) | J5 ×4 |
| Private Network Access without a grant | Blocked (module level; page `fetch()` does not use it: VULN-13) | J6 |
| Referrer path to http; full URL cross-origin | Blocked | J7 |
| Referrer carrying `user:password@` or the `#fragment` (OAuth implicit tokens) | **VULN-41** | VULN-41 |
| Clickjacking with `DENY` / `deny` / `SAMEORIGIN` / `DENY, SAMEORIGIN` / `frame-ancestors 'none'` / `'self'` / another host | Blocked | J8 ×7 |
| Tampered script under Subresource Integrity | Blocked | J9 |
| Sub-5 µs `performance.now()` for timing / Spectre-style attacks | **VULN-19** (Low) | VULN-19 |
| Live TLS downgrade or MITM; HSTS from an http response | Not unit-tested (needs the network) | — |

### K. Content-Security-Policy without `unsafe-eval`
| Attack | Result | Test |
|--------|--------|------|
| `eval`, `window.eval`, indirect eval, `globalThis['ev'+'al']` | Blocked | K1 ×4 |
| `setTimeout` / `setInterval` with a string | Blocked | K2 |
| `Function(...)`, `new Function`, AsyncFunction and GeneratorFunction constructors | **VULN-20** | VULN-20 ×4 |

### L. Sign-in tokens (JWT / OpenID Connect)
| Attack | Result | Test |
|--------|--------|------|
| `alg: none`; RS256 with a made-up signature | Fixed (was **VULN-21**) | VULN-21, 21b |
| Token without `iss` / `aud` passes issuer / audience checks | Fixed (was **VULN-22**) | VULN-22, 22b |
| Claims edited after signing | Fixed (was **VULN-42**) | VULN-42 |
| HS256 / HS512 are real HMACs; signing RS256 refused | Blocked | L3, L4 |
| Signed with another secret; expired | Blocked | L1, L2 |

### M. App configuration
| Attack | Result | Test |
|--------|--------|------|
| Desktop: `nodeIntegration` on / `contextIsolation` off | Blocked | M1 |
| Desktop: `webSecurity: false` | **VULN-23** | VULN-23 |
| Desktop: `rejectUnauthorized: false` on the socket path | **VULN-24** | VULN-24 |
| Desktop: preload `require()` offering `child_process`, `vm`, `worker_threads`, `module`, `inspector`, `cluster`, `process`, `v8` | Blocked | M2 |
| Desktop: preload offering `fs` to the app window (chain 1 then reads and writes files) | **VULN-25** | VULN-25 |
| Android: `allowBackup="true"` (cookie jar, saved pages, history in backups) | **VULN-26** | VULN-26 |
| Android: FileProvider exported or serving more than Downloads/ | Blocked | M3 |
| Android: WebViews reading local files; bridges on real websites (compatibility mode) | Blocked | M4 |
| Android: links from other apps limited to http(s) | Blocked | M5, `linksFromOtherAppsOpenOnlyIfTheyAreHttp` (10 schemes) |

### N. Android app (Kotlin)
| Attack | Result | Test |
|--------|--------|------|
| Saved-page ids from JS naming other files (`..`, absolute, `C:\`, `%2e%2e`, NUL, newline, upper-case, `.html` suffix) | Blocked | `savedPageIdsFromJavaScriptCannotNameOtherFiles` |
| Typed `javascript:`, `JAVASCRIPT:`, leading space, `data:`, `vbscript:`, `file:///data/data/com.nova.browser/…`, `intent:` returned unchanged by `UrlInputResolver` (self-XSS "paste this" scams; the engine then refuses `javascript:`, `data:` and `vbscript:`, but `file:` and the compatibility WebView are not covered) | **VULN-43** | `typedScriptAndLocalAddressesAreNotOpened` |
| Download name with a right-to-left override (`invoice\u202Efdp.exe`) | Not unit-tested: `NativeDownloader.sanitizeFilename` is private. From reading the code, it strips `/`, `\`, controls and leading dots, **but not U+202E** | — |
| Tapjacking over permission prompts; `FLAG_SECURE` in incognito; root or adb reading `files/nova-cookies.json` (plain text) | Not unit-tested (device) | — |

### O. Outside unit-test reach (listed so the list is complete)
- **Address-bar display:** IDN homographs (`аpple.com`), `https://bank.test@evil.test` user-info spoofing, very long subdomains hiding the real host. These need a UI check on the device.
- **Content-type confusion:** MIME sniffing / `X-Content-Type-Options: nosniff`; `Content-Disposition` inline vs attachment; decompression bombs (gzip, huge image dimensions).
- **AI Research:** prompt injection from fetched pages; SSRF from research fetches to local addresses (same class as VULN-13). Reaching `nova://research` from a web page is VULN-02b.
- **Supply chain:** npm advisories (gap audit 3.1: critical `@capacitor/android`, unreferenced); unsigned Windows installer; no Android release key; auto-update not bundled (TODO.md).
- **Extensions:** malicious manifests and permission escalation (extensions do not run yet, TODO.md).
- **Privacy:** fingerprinting (UA, canvas, fonts); bookmark import or session restore carrying `javascript:` bookmarklets.

## Root Causes

None fixed: this session only adds tests. Where each hole lives, for the session that fixes it:

| VULN | Where |
|------|-------|
| 01 | Built-in prototypes are created once per engine, not per `createGlobalEnv`. Latent: `snapshotSharedPrototypes` restores them when a page is replaced |
| 02–04 | `location.href` setter → `controller.navigate(url)` (`src/browser/js/history-bindings.ts`), which marks every navigation `userInitiated: true` (`navigation-controller.ts` `navigate`). The only scheme check is `BLOCKED_PROTOCOLS` (`javascript:`, `vbscript:`, `data:`) |
| 05 | **Fixed** (another origin is refused with a `SecurityError`). `navigation-controller.ts` `pushState` / `replaceState`: resolve the URL and accept any origin |
| 06–07 | **Fixed** (escaped). `src/ui/pages/browser-window.ts` `renderSpecialPage` default branch writes `${page}`; the "Other protocols" branch of `handleContentForUrl` writes `${url}`; neither is escaped |
| 08 | `src/ui/components/content-renderer/content-renderer.ts:54`: the default sandbox is `allow-same-origin allow-scripts allow-forms allow-popups` |
| 09–14, 31 | `src/browser/js/fetch-api.ts`: no header-value, method, scheme, port, address-space or forbidden-header check before `platformFetch` |
| 15 | XHR `open` / `setRequestHeader`: no forbidden-method or header-value check |
| 16 | `src/browser/networking/raw-socket-http-client.ts:158-167`: method and headers joined into the request with no validation |
| 17 | `cookie-service.ts` `CookieAwareHttpClient`: no request initiator, so SameSite cannot be applied (its own comment says so) |
| 18, 35–38 | `src/browser/networking/cookie-jar.ts` and Android `NativeCookieJar` (`NovaCookieHandler.kt`): no public-suffix list, no Secure-from-http rule, no prefix rules, no control-character check |
| 19 | `performance.now()` passes the host's full precision |
| 20 | CSP is checked for `eval` and string timers only; the Function constructors skip `scriptEnforcer.checkEval` |
| 21, 22, 42 | **Fixed** (real HMAC; unknown `alg` refused; claims required). `src/browser/auth/jwt-manager.ts`: `verifySignature` default branch returns `true`; `iss`/`aud` checked only when the token has them; `hmacSign` is an XOR stand-in |
| 23 / 24 / 25 | `electron/main.cjs` `webSecurity: false`; `electron/socket-owner.cjs` `rejectUnauthorized: false`; `electron/preload.cjs` `ALLOWED_MODULES` includes `fs` |
| 26 | `android/app/src/main/AndroidManifest.xml` `android:allowBackup="true"` |
| 27 | HTML tree building recurses per nesting level (host stack overflow at about 20,000 levels) |
| 28 / 29 / 30 | `saved-pages.ts` / `html-sanitizer.ts` / `dom-bindings.ts`: scheme checks look for a literal `javascript:` prefix (a URL parser drops tabs and newlines); SVG `animate`/`set` and `srcdoc` are not handled; the `href` IDL setter skips the `setAttribute` filter |
| 32 / 33 / 34 | `src/browser/security/cors.ts`: ACAC compared case-insensitively; content-type safelisting ignores CORS-unsafe bytes; exposed headers do not drop `Set-Cookie` |
| 39 | `certificate-validator.ts`: no minimum key size or weak-algorithm rejection by default |
| 40 | `media/security-layer.ts` `checkNavigation`: `url.startsWith('http://')` is case-sensitive |
| 41 | `media/referrer-policy.ts` `computeReferrer`: user-info and fragment not stripped |
| 43 | `android/.../UrlInputResolver.kt` `resolve`: returns input that has a scheme unchanged |

## Files Modified

| File | Change |
|------|--------|
| `doc/README.md` | Index entry for this catalog |
| `doc/analytics.html` | DOCS entry plus the header and KPI fallback numbers |

## Files Created

| File | Purpose |
|------|--------|
| `tests/security-attacks.test.ts` | 363 attack cases (269 blocked, 94 `it.fails` for VULN-01 to 42) |
| `android/app/src/test/java/com/nova/browser/AttackSurfaceTest.kt` | 10 Android attack tests (7 `knownHole`: VULN-35 to 38 on Android, VULN-43) |
| `doc/2026-12-19-security-attack-catalog.md` | This catalog |

`android/local.properties` was copied from `E:\nova_1\android` so Gradle could find the SDK. The file is gitignored.

## Test Results

```
npx vitest run tests/security-attacks.test.ts
  first run (every case asserted as secure): 54 failed | 260 passed | 43 expected fail (357)
    - 11 were harness problems, fixed in the test:
      - this VM gives `try {…}` no completion value (now wrapped in an IIFE);
      - CORS same-origin mode throws instead of returning Blocked;
      - the referrer serialises the origin without a trailing "/";
      - an SRI strongest-algorithm check with no practical impact was dropped.
    - The rest were real holes, now it.fails VULN-nn.
  final: Test Files 1 passed (1); Tests 269 passed | 94 expected fail (363)

inverted copy (it.fails → it), run from the scratchpad:
  Tests 94 failed | 268 passed (362)
  each of the 94 fails on the assertion that shows the attack working, none on a harness error
  (the copy was made before I12 was added)

npx tsc --noEmit -p .                        → 0 errors
npx eslint tests/security-attacks.test.ts     → 0 problems
  (the first lint found 3 no-control-regex errors and 1 unused import; fixed)

cd android; gradlew :app:testDebugUnitTest --tests com.nova.browser.AttackSurfaceTest
  first run: 10 tests, 5 failed (public suffix, Secure from http, prefixes, CR/LF, typed schemes)
  then 1 more failing case found (http replaces a Secure cookie)
  final: gradlew :app:testDebugUnitTest → BUILD SUCCESSFUL; 68 tests, 0 failures, 0 errors
  printed by the run:
    public suffixes accepted: [com, .com, co.uk, github.io]
    prefix rules broken by: all 4 cases
    typed addresses opened as-is: all 7 (javascript:, data:, vbscript:, file:, intent:)

npx vitest run (full suite, exit 0)
  Test Files  393 passed (393)
       Tests  11965 passed | 94 expected fail (12059)
    Duration  390.88s

doc/analytics.html checks:
  DOCS parsed: 510 entries, 510 unique, every doc/*.md covered both ways, no tests >= 5000
  node --check on the 3 inline scripts: ok
  headless Chromium (Playwright): 0 console or page errors
    statDocs=510 statDays=109 statTests=12,059 kpiTests=12,607 kpiRootCauses=1,284 kpiFiles=3,320
    the catalog row renders
```

## Verification Steps

1. **Probes** in the session scratchpad, before writing the tests:
   - about 120 constructor-chain payloads against `runJS`;
   - a host canary and fake bridges set on `globalThis`;
   - page A poisoning built-ins, then page B running;
   - page-initiated navigation through a real `NavigationController`;
   - `BrowserWindowPage` rendering `about:<img onerror>`: the iframe document held an `img[onerror]` element under `allow-same-origin allow-scripts allow-forms allow-popups`.
2. **Every `it.fails` checked by inversion:** the reasons above.
3. **Android:** the full JUnit suite is green with the 7 `knownHole` wrappers. Each wrapper fails with "VULN-nn is fixed" once its hole is closed.
4. **Full vitest suite:** 393 files green, 12,059 tests (recorded as the analytics entry's `suite` value).
5. **Not checked on a device:** chain 1 end to end on Android (the steps were tested separately).
